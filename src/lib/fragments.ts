export function* fragments(text: string) {
  let part = '',
    bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 3000) {
      yield part;
      part = '';
      bytes = 0;
    }
    part += char;
    bytes += size;
  }
  if (part) yield part;
}
