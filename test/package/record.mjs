// NODE_OPTIONS の --import で、確かめる相手のプロセスに読み込ませる。
// 通信しようとした先と、起動した別のプロセスを、KASASAGI_RECORD のファイルに 1 行ずつ残す。
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const { KASASAGI_RECORD: file } = process.env;
const watch = (object, name, kind, pick) => {
  const original = object[name];
  object[name] = function (...args) {
    appendFileSync(file, `${JSON.stringify([kind, pick(args)])}\n`);
    return original.apply(this, args);
  };
};
if (file) {
  // http、https、tls、fetch も、最後はここを通る
  watch(net.Socket.prototype, "connect", "connect", (args) => {
    const [first] = args.flat();
    return typeof first === "object" ? [first.host, first.port, first.path] : args.flat();
  });
  for (const name of ["lookup", "resolve", "resolve4", "resolve6"]) watch(dns, name, "dns", ([host]) => host);
  watch(dns.promises, "lookup", "dns", ([host]) => host);
  watch(dgram, "createSocket", "udp", () => null);
  for (const name of ["spawn", "exec", "execFile", "fork", "spawnSync", "execSync", "execFileSync"]) {
    watch(childProcess, name, "process", ([command, args]) => [command, args]);
  }
  syncBuiltinESMExports();
}
