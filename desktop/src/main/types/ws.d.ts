declare module 'ws' {
    export class WebSocketServer {
        constructor(options?: any);
        on(event: string, callback: (...args: any[]) => void): void;
        close(callback?: () => void): void;
    }
    export class WebSocket {
        static OPEN: number;
        static CLOSED: number;
        static CLOSING: number;
        static CONNECTING: number;
        constructor(address: string | URL, options?: any);
        readyState: number;
        on(event: string, callback: (...args: any[]) => void): void;
        send(data: any): void;
        close(): void;
    }
    export default WebSocket;
}
