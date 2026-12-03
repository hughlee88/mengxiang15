/**
 * Korean particles chosen by the final consonant (받침) of the preceding word, for UI messages built from variables:
 * withRo("수령") → "수령으로", withRo("이용 완료") → "이용 완료로", withRo("서울") → "서울로" (ㄹ 받침 takes 로).
 * Digits are read as Sino-Korean numbers (1 일 → ㄹ, 3 삼 → ㅁ …). Other characters (Latin, symbols) are treated as
 * having no 받침.
 */
const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
/** jongseong index of the digit's Korean reading: 영 일 이 삼 사 오 육 칠 팔 구 */
const DIGIT_JONG = [21, 8, 0, 16, 0, 0, 1, 8, 8, 0];
const RIEUL = 8;

/** jongseong index (0 = none) of the last meaningful character; trailing spaces / closing quotes / brackets ignored */
export function finalJong(word: string): number {
  const s = word.replace(/[\s'"’”)\]}>」』】]+$/u, "");
  const ch = s.at(-1);
  if (!ch) return 0;
  const code = ch.codePointAt(0)!;
  if (code >= HANGUL_START && code <= HANGUL_END) return (code - HANGUL_START) % 28;
  if (ch >= "0" && ch <= "9") return DIGIT_JONG[Number(ch)]!;
  return 0;
}

/** 로 / 으로 */
export function ro(word: string): "로" | "으로" {
  const j = finalJong(word);
  return j === 0 || j === RIEUL ? "로" : "으로";
}
/** 을 / 를 */
export function eulReul(word: string): "을" | "를" {
  return finalJong(word) === 0 ? "를" : "을";
}
/** 이 / 가 */
export function iGa(word: string): "이" | "가" {
  return finalJong(word) === 0 ? "가" : "이";
}

export const withRo = (word: string) => word + ro(word);
export const withEulReul = (word: string) => word + eulReul(word);
