// Remote Helper: runs CLI command lines for flipper-wifi-remote.
//
// The Expansion-module RPC session has no text CLI, so the web app starts this app with
// RPC app start (args "RPC"), sends requests via RPC app data exchange and receives the output
// the same way. See docs/PROTOCOL.md section 3 for the message format.
//
// The app creates no view port: the screen keeps showing whatever was there.

#include <furi.h>
#include <furi_hal_rtc.h>
#include <rpc/rpc_app.h>
#include <cli/cli.h>
#include <toolbox/cli/shell/cli_shell.h>
#include <toolbox/pipe.h>
#include <toolbox/strint.h>
#include <notification/notification_messages.h>
#include <dialogs/dialogs.h>

#define TAG "FwrHelper"

#define HELPER_PROTOCOL  "1"
#define IDLE_EXIT_MS     10000 // exit when no request arrives for this long
#define SHELL_START_MS   2000
#define CTRL_C_WAIT_MS   3000
#define TIMEOUT_MAX_MS   60000
#define OUT_CHUNK        384
#define PROMPT           "\n>: "
#define PROMPT_LEN       4
#define REFUSED_TEXT     "cannot be run while an application is open"
#define BUFFERED_MAX     1024 // output kept back for commands that may need the fallback

typedef enum {
    HelperEventData,
    HelperEventExit,
    HelperEventSessionClose,
    HelperEventSignalExit,
} HelperEventType;

typedef struct {
    HelperEventType type;
    char* data; // zero-terminated copy of the data exchange payload
    size_t size;
} HelperEvent;

typedef struct {
    FuriMutex* rpc_mutex;
    RpcAppSystem* rpc; // NULL once the RPC session is gone
    FuriMessageQueue* queue;
    PipeSide* pipe; // our side; the shell owns the other one
    PipeSide* shell_pipe;
    CliShell* shell;
    bool shell_broken;
} Helper;

// Same lookup the system shell uses, so external commands (e.g. neofetch) work here too.
static const CliCommandExternalConfig helper_ext_config = {
    .search_directory = "/ext/apps_data/cli/plugins",
    .fal_prefix = "cli_",
    .appid = "cli",
};

// ------------------------------------------------------------------ RPC --

static void helper_rpc_callback(const RpcAppSystemEvent* event, void* context) {
    Helper* h = context;
    HelperEvent ev = {0};

    switch(event->type) {
    case RpcAppEventTypeSessionClose:
        // The session (and its RpcAppSystem) is going away: stop using it right now.
        furi_mutex_acquire(h->rpc_mutex, FuriWaitForever);
        rpc_system_app_set_callback(h->rpc, NULL, NULL);
        h->rpc = NULL;
        furi_mutex_release(h->rpc_mutex);
        ev.type = HelperEventSessionClose;
        break;
    case RpcAppEventTypeAppExit:
        ev.type = HelperEventExit;
        break;
    case RpcAppEventTypeDataExchange:
        ev.type = HelperEventData;
        ev.size = event->data.bytes.size;
        ev.data = malloc(ev.size + 1);
        if(ev.size) memcpy(ev.data, event->data.bytes.ptr, ev.size);
        ev.data[ev.size] = '\0';
        break;
    default:
        // Load file and button events are not part of the helper protocol.
        rpc_system_app_confirm(h->rpc, false);
        return;
    }
    furi_check(furi_message_queue_put(h->queue, &ev, FuriWaitForever) == FuriStatusOk);
}

static bool helper_signal_callback(uint32_t signal, void* arg, void* context) {
    UNUSED(arg);
    Helper* h = context;
    if(signal != FuriSignalExit) return false;
    // `loader close` asks us to exit.
    HelperEvent ev = {.type = HelperEventSignalExit};
    return furi_message_queue_put(h->queue, &ev, 0) == FuriStatusOk;
}

static void helper_confirm(Helper* h, bool ok) {
    furi_mutex_acquire(h->rpc_mutex, FuriWaitForever);
    if(h->rpc) rpc_system_app_confirm(h->rpc, ok);
    furi_mutex_release(h->rpc_mutex);
}

/** Send `kind` + data to the web app, split into chunks. */
static void helper_send(Helper* h, char kind, const char* data, size_t size) {
    uint8_t buf[OUT_CHUNK + 1];
    buf[0] = (uint8_t)kind;
    do {
        size_t n = MIN(size, (size_t)OUT_CHUNK);
        if(n) memcpy(buf + 1, data, n);
        furi_mutex_acquire(h->rpc_mutex, FuriWaitForever);
        if(h->rpc) rpc_system_app_exchange_data(h->rpc, buf, n + 1);
        furi_mutex_release(h->rpc_mutex);
        data += n;
        size -= n;
    } while(size);
}

static void helper_send_str(Helper* h, char kind, const char* text) {
    helper_send(h, kind, text, strlen(text));
}

// ---------------------------------------------------------------- shell --

static void helper_motd(void* context) {
    UNUSED(context);
}

/** Output collector: drops CR and the echoed command line, keeps back a possible prompt. */
typedef struct {
    Helper* h;
    FuriString* pending; // received but not yet sent
    bool skip_echo; // drop everything up to the first newline
    bool stream; // send completed text as it arrives
} Reader;

static void reader_flush(Reader* r, bool all) {
    size_t len = furi_string_size(r->pending);
    size_t keep = all ? 0 : MIN(len, (size_t)(PROMPT_LEN - 1));
    if(len - keep == 0) return;
    helper_send(r->h, 'o', furi_string_get_cstr(r->pending), len - keep);
    furi_string_right(r->pending, len - keep);
}

/** Read shell output until the prompt. Returns false on timeout or a broken pipe. */
static bool reader_wait_prompt(Reader* r, uint32_t timeout_ms) {
    const uint32_t start = furi_get_tick();
    const uint32_t timeout = furi_ms_to_ticks(timeout_ms);
    char tmp[64];

    for(;;) {
        size_t avail = pipe_bytes_available(r->h->pipe);
        if(avail) {
            size_t n = pipe_receive(r->h->pipe, tmp, MIN(avail, sizeof(tmp)));
            for(size_t i = 0; i < n; i++) {
                char c = tmp[i];
                if(c == '\r') continue;
                if(r->skip_echo) {
                    if(c == '\n') r->skip_echo = false;
                    continue;
                }
                furi_string_push_back(r->pending, c);
            }
            if(furi_string_end_with_str(r->pending, PROMPT)) {
                size_t len = furi_string_size(r->pending);
                furi_string_left(r->pending, len - PROMPT_LEN);
                return true;
            }
            if(r->stream && furi_string_size(r->pending) >= OUT_CHUNK) reader_flush(r, false);
            continue;
        }
        if(pipe_state(r->h->pipe) == PipeStateBroken) return false;
        if(furi_get_tick() - start > timeout) return false;
        if(r->stream && furi_string_size(r->pending) >= PROMPT_LEN) reader_flush(r, false);
        furi_delay_ms(5);
    }
}

static bool helper_shell_start(Helper* h) {
    if(h->shell) return !h->shell_broken;

    PipeSideBundle bundle = pipe_alloc(512, 1);
    h->pipe = bundle.alices_side;
    h->shell_pipe = bundle.bobs_side;
    CliRegistry* registry = furi_record_open(RECORD_CLI);
    h->shell =
        cli_shell_alloc(helper_motd, NULL, h->shell_pipe, registry, &helper_ext_config);
    cli_shell_start(h->shell);

    // Wait for the first prompt.
    Reader r = {.h = h, .pending = furi_string_alloc(), .skip_echo = false, .stream = false};
    bool ok = reader_wait_prompt(&r, SHELL_START_MS);
    furi_string_free(r.pending);
    if(!ok) {
        FURI_LOG_E(TAG, "shell did not start");
        h->shell_broken = true;
    }
    return ok;
}

static void helper_shell_stop(Helper* h) {
    if(!h->shell) return;
    // Freeing our side breaks the pipe; the shell thread then stops on its own.
    pipe_free(h->pipe);
    cli_shell_join(h->shell);
    cli_shell_free(h->shell);
    pipe_free(h->shell_pipe);
    h->shell = NULL;

    // Every shell registers these commands in the shared registry with itself as context.
    // Ours is gone now, so remove them before anyone (e.g. the USB CLI) can call into freed
    // memory. A new USB CLI session registers them again.
    CliRegistry* registry = furi_record_open(RECORD_CLI);
    cli_registry_delete_command(registry, "help");
    cli_registry_delete_command(registry, "?");
    cli_registry_delete_command(registry, "exit");
    cli_registry_delete_command(registry, "reload_ext_cmds");
    furi_record_close(RECORD_CLI);
    furi_record_close(RECORD_CLI); // opened in helper_shell_start
}

// ------------------------------------------------- notification fallback --

/** `led <r|g|b|bl> <0-255>`, same behaviour as the system command. */
static void helper_fallback_led(FuriString* out, const char* args) {
    NotificationMessage message = {0};
    char name[4] = {0};
    size_t i = 0;
    while(args[i] && args[i] != ' ' && i < sizeof(name) - 1) {
        name[i] = args[i];
        i++;
    }
    const char* value_str = args + i;
    while(*value_str == ' ')
        value_str++;

    if(!strcmp(name, "r")) {
        message.type = NotificationMessageTypeLedRed;
    } else if(!strcmp(name, "g")) {
        message.type = NotificationMessageTypeLedGreen;
    } else if(!strcmp(name, "b")) {
        message.type = NotificationMessageTypeLedBlue;
    } else if(!strcmp(name, "bl")) {
        message.type = NotificationMessageTypeLedDisplayBacklight;
    } else {
        furi_string_set(out, "Usage: led <r|g|b|bl> <0-255>\n");
        return;
    }
    uint32_t value;
    if(strint_to_uint32(value_str, NULL, &value, 10) != StrintParseNoError || value > 255) {
        furi_string_set(out, "Usage: led <r|g|b|bl> <0-255>\n");
        return;
    }
    message.data.led.value = value;
    const NotificationSequence sequence = {&message, NULL};
    NotificationApp* notification = furi_record_open(RECORD_NOTIFICATION);
    notification_internal_message_block(notification, &sequence);
    furi_record_close(RECORD_NOTIFICATION);
}

/** `vibro <1|0>`, same behaviour as the system command. */
static void helper_fallback_vibro(FuriString* out, const char* args) {
    if(!strcmp(args, "0")) {
        NotificationApp* notification = furi_record_open(RECORD_NOTIFICATION);
        notification_message_block(notification, &sequence_reset_vibro);
        furi_record_close(RECORD_NOTIFICATION);
    } else if(!strcmp(args, "1")) {
        if(furi_hal_rtc_is_flag_set(FuriHalRtcFlagStealthMode)) {
            furi_string_set(
                out, "Flipper is in stealth mode. Unmute the device to control vibration.\n");
            return;
        }
        // The notification service ignores this when vibration is off in the settings.
        NotificationApp* notification = furi_record_open(RECORD_NOTIFICATION);
        notification_message_block(notification, &sequence_set_vibro_on);
        furi_record_close(RECORD_NOTIFICATION);
    } else {
        furi_string_set(out, "Usage: vibro <1|0>\n");
    }
}

typedef void (*FallbackFn)(FuriString* out, const char* args);

/** Commands the shell refuses while any app (this one) is running, done directly instead. */
static FallbackFn helper_fallback_for(const char* line, const char** args) {
    static const struct {
        const char* name;
        FallbackFn fn;
    } table[] = {
        {"led", helper_fallback_led},
        {"vibro", helper_fallback_vibro},
    };
    for(size_t i = 0; i < COUNT_OF(table); i++) {
        size_t n = strlen(table[i].name);
        if(!strncmp(line, table[i].name, n) && (line[n] == ' ' || line[n] == '\0')) {
            *args = line[n] ? line + n + 1 : line + n;
            return table[i].fn;
        }
    }
    return NULL;
}

// ------------------------------------------------------------- requests --

/** `cli <timeout_ms> <line>`: run one command line, stream 'o' chunks, end with 'e'. */
static void helper_cmd_cli(Helper* h, const char* params) {
    char* rest;
    uint32_t timeout_ms;
    if(strint_to_uint32(params, &rest, &timeout_ms, 10) != StrintParseNoError || *rest != ' ' ||
       !rest[1] || strchr(rest + 1, '\r') || strchr(rest + 1, '\n')) {
        helper_confirm(h, false);
        return;
    }
    const char* line = rest + 1;
    timeout_ms = CLAMP(timeout_ms, (uint32_t)TIMEOUT_MAX_MS, 500UL);
    helper_confirm(h, true);

    // A nested RPC session on our pipe would never end.
    if(!strncmp(line, "start_rpc_session", 17)) {
        helper_send_str(h, 'e', "error not available through the helper");
        return;
    }
    if(!helper_shell_start(h)) {
        helper_send_str(h, 'e', "error shell not available");
        return;
    }

    const char* fallback_args = NULL;
    FallbackFn fallback = helper_fallback_for(line, &fallback_args);

    Reader r = {
        .h = h,
        .pending = furi_string_alloc(),
        .skip_echo = true,
        // Output of fallback candidates is kept back until we know whether it was refused.
        .stream = fallback == NULL,
    };
    pipe_send(h->pipe, line, strlen(line));
    pipe_send(h->pipe, "\r", 1);

    bool ok = reader_wait_prompt(&r, timeout_ms);
    if(!ok) {
        // Interactive commands (e.g. top) end with Ctrl-C.
        pipe_send(h->pipe, "\x03", 1);
        Reader tail = {.h = h, .pending = furi_string_alloc(), .stream = false};
        if(!reader_wait_prompt(&tail, CTRL_C_WAIT_MS)) h->shell_broken = true;
        furi_string_free(tail.pending);
    }

    if(fallback && ok && furi_string_search_str(r.pending, REFUSED_TEXT) != FURI_STRING_FAILURE) {
        furi_string_reset(r.pending);
        fallback(r.pending, fallback_args);
        helper_send_str(h, 'i', "fallback");
    } else if(!r.stream && furi_string_size(r.pending) > BUFFERED_MAX) {
        furi_string_left(r.pending, BUFFERED_MAX);
    }
    reader_flush(&r, true);
    furi_string_free(r.pending);
    helper_send_str(h, 'e', ok ? "ok" : (h->shell_broken ? "timeout shell stuck" : "timeout"));
}

static void helper_handle_data(Helper* h, const HelperEvent* ev) {
    if(!strncmp(ev->data, "cli ", 4)) {
        helper_cmd_cli(h, ev->data + 4);
    } else if(!strcmp(ev->data, "ver")) {
        helper_confirm(h, true);
        helper_send_str(h, 'v', HELPER_PROTOCOL);
    } else {
        helper_confirm(h, false);
    }
}

// ----------------------------------------------------------------- main --

static void helper_show_info(void) {
    DialogsApp* dialogs = furi_record_open(RECORD_DIALOGS);
    DialogMessage* message = dialog_message_alloc();
    dialog_message_set_header(message, "Remote Helper", 64, 2, AlignCenter, AlignTop);
    dialog_message_set_text(
        message,
        "Started by the web remote.\nNothing to do here.",
        64,
        32,
        AlignCenter,
        AlignCenter);
    dialog_message_set_buttons(message, NULL, "OK", NULL);
    dialog_message_show(dialogs, message);
    dialog_message_free(message);
    furi_record_close(RECORD_DIALOGS);
}

int32_t fwr_helper_app(void* p) {
    const char* args = p;
    uint32_t rpc_address = 0;
    if(!args || sscanf(args, "RPC %lX", &rpc_address) != 1 || !rpc_address) {
        helper_show_info();
        return 0;
    }

    Helper* h = malloc(sizeof(Helper));
    h->rpc_mutex = furi_mutex_alloc(FuriMutexTypeNormal);
    h->queue = furi_message_queue_alloc(4, sizeof(HelperEvent));
    h->rpc = (RpcAppSystem*)rpc_address;
    furi_thread_set_signal_callback(furi_thread_get_current(), helper_signal_callback, h);

    rpc_system_app_set_callback(h->rpc, helper_rpc_callback, h);
    rpc_system_app_send_started(h->rpc);
    FURI_LOG_I(TAG, "started");

    bool running = true;
    while(running) {
        HelperEvent ev;
        if(furi_message_queue_get(h->queue, &ev, furi_ms_to_ticks(IDLE_EXIT_MS)) !=
           FuriStatusOk) {
            FURI_LOG_I(TAG, "idle, exiting");
            break;
        }
        switch(ev.type) {
        case HelperEventData:
            helper_handle_data(h, &ev);
            break;
        case HelperEventExit:
            helper_confirm(h, true);
            running = false;
            break;
        case HelperEventSessionClose:
        case HelperEventSignalExit:
            running = false;
            break;
        }
        free(ev.data);
    }

    helper_shell_stop(h);
    furi_thread_set_signal_callback(furi_thread_get_current(), NULL, NULL);

    // Answer requests that arrived after we decided to exit, so no command is left pending.
    HelperEvent ev;
    while(furi_message_queue_get(h->queue, &ev, 0) == FuriStatusOk) {
        if(ev.type == HelperEventData || ev.type == HelperEventExit)
            helper_confirm(h, ev.type == HelperEventExit);
        free(ev.data);
    }

    furi_mutex_acquire(h->rpc_mutex, FuriWaitForever);
    if(h->rpc) {
        rpc_system_app_send_exited(h->rpc);
        rpc_system_app_set_callback(h->rpc, NULL, NULL);
        h->rpc = NULL;
    }
    furi_mutex_release(h->rpc_mutex);

    furi_message_queue_free(h->queue);
    furi_mutex_free(h->rpc_mutex);
    free(h);
    FURI_LOG_I(TAG, "exited");
    return 0;
}
