/**
 * Customer PIN lengths — shared by the server (src/server/config.ts AUTH, auth/password.ts checkPinRules) and the
 * customer login / register / PIN-change screen. Security constants, not business settings.
 *  - new PINs (registration, PIN change): exactly PIN_LENGTH digits (owner decision 2026-12-10)
 *  - login: PINs set before that decision may have PIN_LOGIN_MIN…PIN_LENGTH digits; those customers are flagged
 *    (users.must_change_pin) and must set a new 6-digit PIN before using their account
 */
export const PIN_LENGTH = 6;
export const PIN_LOGIN_MIN = 4;

/** shape check only (the server also rejects trivial PINs such as 000000 / 123456) */
export const isNewPinFormat = (pin: string) => new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin);
export const isLoginPinFormat = (pin: string) => new RegExp(`^\\d{${PIN_LOGIN_MIN},${PIN_LENGTH}}$`).test(pin);
