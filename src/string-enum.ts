import { Type, type TUnsafe } from "typebox";

/**
 * Creates a string enum schema that serializes as `{ type: "string", enum: [...] }`.
 * Tool discriminants use this instead of `Type.Literal`, whose `const` output
 * restricted JSON-Schema subsets such as DeepSeek accept less readily.
 *
 * Local TypeBox-typed equivalent of pi-ai's `StringEnum`. pi-ai 1.5.0 returns
 * pi-schema's `Schema`, which `Type.Object` does not treat as a TypeBox schema, so
 * `Static` of an object built from it widens to `unknown` and the request union
 * stops discriminating.
 */
export function StringEnum<T extends readonly string[]>(
  values: T,
  options?: { description?: string; default?: T[number] },
): TUnsafe<T[number]> {
  return Type.Unsafe<T[number]>({
    type: "string",
    enum: values,
    ...(options?.description && { description: options.description }),
    ...(options?.default && { default: options.default }),
  });
}
