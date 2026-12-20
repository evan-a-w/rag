// Only the portable Stag calculator crosses the JS byte-string boundary.
let run;
export function ragRegister(callback) {
  run = callback;
}
export function calculate(message) {
  let bytes = "";
  for (const n of new TextEncoder().encode(message)) bytes += String.fromCharCode(n);
  const result = run(bytes);
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(result, (c) => c.charCodeAt(0))),
  );
}
