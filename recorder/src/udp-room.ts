// Room for a whole picture in every network socket of this program. Windows gives a socket 64 KB, and a full picture from
// the doorbell is 150 to 370 KB in one burst: whenever the program was busy for a moment, as it is when a call starts, the
// rest was thrown away without a trace (measured 2027-01-02: 55 of 300 packets kept, 300 of 300 with this).
// ring-client-api makes its sockets deep inside, so this is set where sockets are made. Import it before that library.
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';

export const ROOM = 4 * 1024 * 1024;
const make = dgram.createSocket as (o: dgram.SocketOptions, cb?: any) => dgram.Socket;
(dgram as { createSocket: unknown }).createSocket = (o: dgram.SocketType | dgram.SocketOptions, cb?: unknown) => make({ recvBufferSize: ROOM, ...(typeof o === 'string' ? { type: o } : o) }, cb);
syncBuiltinESMExports();   // for code that took createSocket by name
