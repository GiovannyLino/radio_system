// Normalização de texto em português para comparação: minúsculas, sem acentos, espaços simples.

/** @param {string} s */
export function normalize(s) {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[“”"']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
