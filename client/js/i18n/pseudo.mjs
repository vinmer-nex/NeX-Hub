/**
 * Dev-only pseudo-locale transform.
 *
 * It is applied to an already formatted message, so ICU syntax has already
 * been consumed and cannot be corrupted. As an extra safeguard, brace-delimited
 * segments are left untouched.
 */

const LATIN_MAP = {
  a: 'å', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'î',
  j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ', n: 'ñ', o: 'ö', p: 'þ', q: 'ǫ', r: 'ŕ',
  s: 'š', t: 'ţ', u: 'û', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž'
};

const CYRILLIC_MAP = {
  а: 'ӓ', б: 'б', в: 'в', г: 'ғ', д: 'д', е: 'ӗ', ё: 'ӗ', ж: 'ж', з: 'ӟ',
  и: 'ӥ', й: 'й', к: 'қ', л: 'л', м: 'м', н: 'ң', о: 'ө', п: 'п', р: 'р',
  с: 'с', т: 'т', у: 'ӳ', ф: 'ф', х: 'х', ц: 'ц', ч: 'ч', ш: 'ш', щ: 'щ',
  ъ: 'ъ', ы: 'ы', ь: 'ь', э: 'э', ю: 'ю', я: 'я'
};

const LATIN_VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const CYRILLIC_VOWELS = new Set(['а', 'е', 'ё', 'и', 'о', 'у', 'ы', 'э', 'ю', 'я']);

function upperMapped(mapped) {
  return mapped.toUpperCase();
}

function transformChar(ch) {
  const lower = ch.toLowerCase();
  const isUpper = ch !== lower && ch.toUpperCase() === ch;

  let mapped = null;
  let vowel = false;

  if (Object.prototype.hasOwnProperty.call(LATIN_MAP, lower)) {
    mapped = isUpper ? upperMapped(LATIN_MAP[lower]) : LATIN_MAP[lower];
    vowel = LATIN_VOWELS.has(lower);
  } else if (Object.prototype.hasOwnProperty.call(CYRILLIC_MAP, lower)) {
    mapped = isUpper ? upperMapped(CYRILLIC_MAP[lower]) : CYRILLIC_MAP[lower];
    vowel = CYRILLIC_VOWELS.has(lower);
  }

  if (mapped === null) return ch;
  return vowel ? mapped + mapped : mapped;
}

export function pseudoTransform(input) {
  if (input === null || input === undefined) return '';
  const text = String(input);
  if (!text) return text;

  let out = '';
  let braceDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      braceDepth++;
      out += ch;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      out += ch;
      continue;
    }
    if (braceDepth > 0) {
      out += ch;
      continue;
    }
    out += transformChar(ch);
  }
  return out;
}
