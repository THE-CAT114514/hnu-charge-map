"""Minimal zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC-M, V1-V6) PNG encoder."""

import struct
import zlib

# (version, data_codewords, num_blocks, ec_per_block, align_centers)
_VERSIONS_M = (
    (1, 16, 1, 10, ()),
    (2, 28, 1, 16, (6, 18)),
    (3, 44, 1, 26, (6, 22)),
    (4, 64, 2, 18, (6, 26)),
    (5, 86, 2, 24, (6, 30)),
    (6, 108, 4, 16, (6, 34)),
)


def _gf_mul(x, y):
    res = 0
    for i in range(7, -1, -1):
        res = (res << 1) ^ ((res >> 7) * 0x11D)
        if (y >> i) & 1:
            res ^= x
    return res


def _rs_divisor(degree):
    result = [0] * (degree - 1) + [1]
    root = 1
    for _ in range(degree):
        for j in range(degree):
            result[j] = _gf_mul(result[j], root)
            if j + 1 < degree:
                result[j] ^= result[j + 1]
        root = _gf_mul(root, 0x02)
    return result


def _rs_remainder(data, divisor):
    result = [0] * len(divisor)
    for b in data:
        factor = b ^ result.pop(0)
        result.append(0)
        for i, coef in enumerate(divisor):
            result[i] ^= _gf_mul(coef, factor)
    return result


def _encode_data_codewords(payload, data_cw):
    bits = []

    def append_bits(val, length):
        for i in range(length - 1, -1, -1):
            bits.append((val >> i) & 1)

    append_bits(0b0100, 4)  # Byte mode
    append_bits(len(payload), 8)  # Character count (V1-V9)
    for byte in payload:
        append_bits(byte, 8)

    cap_bits = data_cw * 8
    append_bits(0, min(4, cap_bits - len(bits)))
    while len(bits) % 8 != 0:
        bits.append(0)

    out = []
    for i in range(0, len(bits), 8):
        val = 0
        for b in bits[i : i + 8]:
            val = (val << 1) | b
        out.append(val)

    pad = (0xEC, 0x11)
    idx = 0
    while len(out) < data_cw:
        out.append(pad[idx & 1])
        idx += 1
    return out


def _interleave_blocks(data, num_blocks, ec_per_block):
    block_data_len = len(data) // num_blocks
    divisor = _rs_divisor(ec_per_block)
    blocks = []
    eccs = []
    for i in range(num_blocks):
        chunk = data[i * block_data_len : (i + 1) * block_data_len]
        blocks.append(chunk)
        eccs.append(_rs_remainder(chunk, divisor))

    out = []
    for i in range(block_data_len):
        for b in blocks:
            out.append(b[i])
    for i in range(ec_per_block):
        for e in eccs:
            out.append(e[i])
    return out


def _format_bits(mask):
    # ECC Level M = 0b00
    data = (0b00 << 3) | mask
    rem = data
    for _ in range(10):
        rem = (rem << 1) ^ ((rem >> 9) * 0x537)
    return ((data << 10) | rem) ^ 0x5412


def _mask_bit(mask, r, c):
    if mask == 0:
        return (r + c) % 2 == 0
    if mask == 1:
        return r % 2 == 0
    if mask == 2:
        return c % 3 == 0
    if mask == 3:
        return (r + c) % 3 == 0
    if mask == 4:
        return (r // 2 + c // 3) % 2 == 0
    if mask == 5:
        return (r * c) % 2 + (r * c) % 3 == 0
    if mask == 6:
        return ((r * c) % 2 + (r * c) % 3) % 2 == 0
    return ((r + c) % 2 + (r * c) % 3) % 2 == 0


def _draw_function_patterns(version, align_centers):
    size = 17 + 4 * version
    modules = [[False] * size for _ in range(size)]
    is_func = [[False] * size for _ in range(size)]

    def set_func(r, c, dark):
        if 0 <= r < size and 0 <= c < size:
            modules[r][c] = dark
            is_func[r][c] = True

    # Timing patterns
    for i in range(size):
        set_func(6, i, i % 2 == 0)
        set_func(i, 6, i % 2 == 0)

    # Finder patterns + separators
    for cr, cc in ((3, 3), (3, size - 4), (size - 4, 3)):
        for dr in range(-4, 5):
            for dc in range(-4, 5):
                dist = max(abs(dr), abs(dc))
                set_func(cr + dr, cc + dc, dist != 2 and dist != 4)

    # Alignment patterns
    for i, r in enumerate(align_centers):
        for j, c in enumerate(align_centers):
            if (i == 0 and j == 0) or (i == 0 and j == len(align_centers) - 1) or (i == len(align_centers) - 1 and j == 0):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    set_func(r + dr, c + dc, max(abs(dr), abs(dc)) != 1)

    # Reserve format info + dark module
    for i in range(9):
        set_func(8, i, False)
        set_func(i, 8, False)
    for i in range(8):
        set_func(8, size - 1 - i, False)
        set_func(size - 1 - i, 8, False)
    set_func(size - 8, 8, True)

    return modules, is_func


def _draw_format_bits(modules, mask):
    size = len(modules)
    bits = _format_bits(mask)

    # Copy 1 around top-left finder
    for i in range(6):
        modules[8][i] = bool((bits >> (14 - i)) & 1)
    modules[8][7] = bool((bits >> 8) & 1)
    modules[8][8] = bool((bits >> 7) & 1)
    modules[7][8] = bool((bits >> 6) & 1)
    for i in range(6):
        modules[5 - i][8] = bool((bits >> (5 - i)) & 1)

    # Copy 2 bottom-left + top-right
    for i in range(7):
        modules[size - 1 - i][8] = bool((bits >> (14 - i)) & 1)
    for i in range(8):
        modules[8][size - 8 + i] = bool((bits >> (7 - i)) & 1)


def _penalty(modules):
    size = len(modules)
    score = 0

    # N1: runs of 5+ same color
    for row in modules:
        run_color = row[0]
        run_len = 1
        for cell in row[1:]:
            if cell == run_color:
                run_len += 1
            else:
                if run_len >= 5:
                    score += run_len - 2
                run_color = cell
                run_len = 1
        if run_len >= 5:
            score += run_len - 2

    for c in range(size):
        run_color = modules[0][c]
        run_len = 1
        for r in range(1, size):
            cell = modules[r][c]
            if cell == run_color:
                run_len += 1
            else:
                if run_len >= 5:
                    score += run_len - 2
                run_color = cell
                run_len = 1
        if run_len >= 5:
            score += run_len - 2

    # N2: 2x2 blocks
    for r in range(size - 1):
        for c in range(size - 1):
            v = modules[r][c]
            if v == modules[r][c + 1] == modules[r + 1][c] == modules[r + 1][c + 1]:
                score += 3

    # N4: dark ratio balance
    dark = sum(1 for row in modules for cell in row if cell)
    total = size * size
    k = abs(dark * 20 - total * 10) // total
    score += k * 10
    return score


def make_qr_matrix(text):
    payload = text.encode("utf-8")
    chosen = None
    for spec in _VERSIONS_M:
        if len(payload) <= spec[1] - 2:
            chosen = spec
            break
    if chosen is None:
        raise ValueError("QR payload too long")

    version, data_cw, num_blocks, ec_per_block, align_centers = chosen
    data = _encode_data_codewords(payload, data_cw)
    codewords = _interleave_blocks(data, num_blocks, ec_per_block)

    base_modules, is_func = _draw_function_patterns(version, align_centers)
    size = len(base_modules)

    # Place codeword bits in zigzag order
    bit_idx = 0
    total_bits = len(codewords) * 8
    right = size - 1
    upward = True
    while right >= 1:
        if right == 6:
            right = 5
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for dc in (0, 1):
                c = right - dc
                if not is_func[r][c]:
                    dark = False
                    if bit_idx < total_bits:
                        dark = bool((codewords[bit_idx >> 3] >> (7 - (bit_idx & 7))) & 1)
                        bit_idx += 1
                    base_modules[r][c] = dark
        right -= 2
        upward = not upward

    best_score = None
    best_modules = None
    for mask in range(8):
        cand = [row[:] for row in base_modules]
        for r in range(size):
            for c in range(size):
                if not is_func[r][c] and _mask_bit(mask, r, c):
                    cand[r][c] = not cand[r][c]
        _draw_format_bits(cand, mask)
        score = _penalty(cand)
        if best_score is None or score < best_score:
            best_score = score
            best_modules = cand

    return best_modules


def _png_chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def make_qr_png(text, scale=10, border=4):
    matrix = make_qr_matrix(text)
    size = len(matrix)
    img_size = (size + 2 * border) * scale

    white_row = bytes([0]) + bytes([255] * img_size)
    raw = bytearray()
    for _ in range(border * scale):
        raw.extend(white_row)

    for row in matrix:
        line = bytearray([0])
        line.extend([255] * (border * scale))
        for cell in row:
            line.extend([0 if cell else 255] * scale)
        line.extend([255] * (border * scale))
        for _ in range(scale):
            raw.extend(line)

    for _ in range(border * scale):
        raw.extend(white_row)

    ihdr = struct.pack(">IIBBBBB", img_size, img_size, 8, 0, 0, 0, 0)  # 8-bit grayscale
    idat = zlib.compress(bytes(raw), 9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )

