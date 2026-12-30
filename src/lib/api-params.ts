import { cityByName } from "./cities";

export function parseCity(raw: string | null) {
  if (!raw) return { value: null };
  const city = cityByName(raw);
  return city ? { value: city.name } : { value: null, error: "bad city" };
}

export function validText(value: string | null, maxLength: number) {
  return value != null && value.trim().length > 0 && value.length <= maxLength;
}
