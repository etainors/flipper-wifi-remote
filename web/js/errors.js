// Error type shared by the RPC client and the helper client.

export class RpcError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'RpcError';
    this.status = status;  // CommandStatus code, or undefined for transport errors
  }
}
