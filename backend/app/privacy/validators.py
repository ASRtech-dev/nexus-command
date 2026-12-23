from __future__ import annotations

import re

_DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE"
_CIF_CONTROL_LETTERS = "JABCDEFGHI"
_CIF_LETTER_ONLY = set("KPQRSW")
_CIF_DIGIT_ONLY = set("ABEH")

_IBAN_LENGTHS: dict[str, int] = {
    "ES": 24,
    "DE": 22,
    "FR": 27,
    "IT": 27,
    "NL": 18,
    "BE": 16,
    "AT": 20,
    "CH": 21,
    "PT": 25,
    "PL": 28,
    "GB": 22,
    "IE": 22,
    "LU": 20,
}

_MX_CURP_STATES = {
    "AS", "BC", "BS", "CC", "CL", "CM", "CS", "CH", "DF", "DG", "GT", "GR",
    "HG", "JC", "MC", "MN", "MS", "NT", "NL", "OC", "PL", "QT", "QR", "SP",
    "SL", "SR", "TC", "TS", "TL", "VZ", "YN", "ZS", "NE",
}


def is_valid_iban(raw: str) -> bool:
    """Validate IBAN length (when country known) and ISO 7064 Mod-97 checksum."""
    cleaned = re.sub(r"[\s-]", "", raw).upper()
    if len(cleaned) < 15 or len(cleaned) > 34 or not cleaned[:2].isalpha() or not cleaned[2:4].isdigit():
        return False
    expected_len = _IBAN_LENGTHS.get(cleaned[:2])
    if expected_len is not None and len(cleaned) != expected_len:
        return False
    rearranged = cleaned[4:] + cleaned[:4]
    numeric_str = "".join(str(ord(ch) - 55) if ch.isalpha() else ch for ch in rearranged)
    if not numeric_str.isdigit():
        return False
    return int(numeric_str) % 97 == 1


def is_valid_es_dni_nie(raw: str) -> bool:
    """Validate Spanish DNI (8 digits + Mod-23 letter), NIE (X/Y/Z), or NIF (K/L/M)."""
    cleaned = re.sub(r"[\s.-]", "", raw).upper()
    if len(cleaned) != 9:
        return False
    prefix_map = {"X": "0", "Y": "1", "Z": "2", "K": "0", "L": "0", "M": "0"}
    if cleaned[0] in {"K", "L", "M"}:
        return cleaned[1:8].isdigit() and cleaned[8].isalpha()
    num_part = prefix_map[cleaned[0]] + cleaned[1:8] if cleaned[0] in prefix_map else cleaned[:8]
    if not num_part.isdigit():
        return False
    expected_letter = _DNI_LETTERS[int(num_part) % 23]
    return cleaned[8] == expected_letter


def is_valid_es_cif(raw: str) -> bool:
    """Validate Spanish corporate CIF control character."""
    cleaned = re.sub(r"[\s.-]", "", raw).upper()
    if not re.fullmatch(r"[ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]", cleaned):
        return False
    letter = cleaned[0]
    digits = [int(d) for d in cleaned[1:8]]
    control = cleaned[8]

    even_sum = digits[1] + digits[3] + digits[5]
    odd_sum = 0
    for idx in (0, 2, 4, 6):
        doubled = digits[idx] * 2
        odd_sum += (doubled // 10) + (doubled % 10)
    total = even_sum + odd_sum
    unit = (10 - (total % 10)) % 10

    expected_digit = str(unit)
    expected_letter = _CIF_CONTROL_LETTERS[unit]

    if letter in _CIF_LETTER_ONLY:
        return control == expected_letter
    if letter in _CIF_DIGIT_ONLY:
        return control == expected_digit
    return control in (expected_digit, expected_letter)


def is_valid_yymmdd(yymmdd: str) -> bool:
    if len(yymmdd) != 6 or not yymmdd.isdigit():
        return False
    month = int(yymmdd[2:4])
    day = int(yymmdd[4:6])
    return 1 <= month <= 12 and 1 <= day <= 31


def is_valid_mx_curp(raw: str) -> bool:
    cleaned = raw.strip().upper()
    if not re.fullmatch(r"[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[0-9A-Z]\d", cleaned):
        return False
    return is_valid_yymmdd(cleaned[4:10]) and cleaned[11:13] in _MX_CURP_STATES


def is_valid_mx_rfc(raw: str) -> bool:
    cleaned = raw.strip().upper()
    if re.fullmatch(r"[A-Z&Ñ]{4}\d{6}[A-Z0-9]{3}", cleaned):
        return is_valid_yymmdd(cleaned[4:10])
    if re.fullmatch(r"[A-Z&Ñ]{3}\d{6}[A-Z0-9]{3}", cleaned):
        return is_valid_yymmdd(cleaned[3:9])
    return False


def is_valid_luhn(raw: str) -> bool:
    digits_only = re.sub(r"[\s-]", "", raw)
    if not digits_only.isdigit() or not (13 <= len(digits_only) <= 19):
        return False
    total = 0
    reverse_digits = digits_only[::-1]
    for idx, ch in enumerate(reverse_digits):
        n = int(ch)
        if idx % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0
