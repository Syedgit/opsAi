/**
 * One opsAi number reaches an owner who may have several stores.
 * The store name is the first line so the thread shows which business it is.
 * Skip when the message already opens with that name.
 */
export function withStoreHeading(storeName: string, message: string): string {
  const name = storeName.trim();
  const body = message.trim();
  if (!name) return body;
  if (!body) return name;
  const first = (body.split('\n')[0] ?? '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
  if (first.toLowerCase().startsWith(name.toLowerCase())) return body;
  return `${name}\n${body}`;
}
