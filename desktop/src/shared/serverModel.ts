/** What a server gets when nobody chose a model. Most OpenAI-compatible servers take it for "the one you have". */
export const ANY_MODEL = 'whisper-1'

/**
 * The name that Whisperio's own server left in the settings ("ggml-base"). It is a file of whisper.cpp, and another
 * server may refuse it. With ".bin" at the end somebody typed it: there are servers that call their models like that.
 */
export const isLeftoverModel = (address: string, name: string): boolean =>
  address.includes('/v1') && /^ggml-/i.test(name.trim()) && !/\.bin$/i.test(name.trim())

/** The model that the server at `address` is asked for. */
export const modelFor = (address: string, name: string): string => (isLeftoverModel(address, name) ? '' : name.trim()) || ANY_MODEL
