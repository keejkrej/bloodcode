// Included in Blood UI's win/text_win.c by sysroot-windows.sh. FACE_SANS is the
// desktop shell's one registration for the four built-in sans weights. Replacing
// those slots keeps text fields, layout, canvas and drawing on the same metrics.
#define BLOODCODE_FACE_SANS 46u
extern IDWriteFontCollection *t3_shell_inter(IDWriteFactory3 *factory);

static bool bloodcode_inter(const WCHAR *name) {
    return !_wcsicmp(name, L"Inter") || !_wcsicmp(name, L"Inter Variable");
}

static bool bloodcode_font(UiText *t, uint32_t face, const WCHAR *name, DWRITE_FONT_WEIGHT weight) {
    IDWriteFontCollection *col = t->sys_col;
    WCHAR family[FAMILY_CAP];
    if (bloodcode_inter(name)) {
        col = t3_shell_inter(t->factory);
        IDWriteFontFamily *ff = NULL;
        if (!col || FAILED(col->lpVtbl->GetFontFamily(col, 0, &ff)) || !ff) return false;
        // DirectWrite adds the optical size to the family name on some systems.
        extract_family_name(ff, family, FAMILY_CAP);
        DW_RELEASE(ff);
        name = family;
    }

    // Keep the previous family intact if a saved family is no longer installed.
    bool sans = face == BLOODCODE_FACE_SANS;
    uint32_t count = sans ? 4u : 1u;
    FaceSlot found[4] = {0};
    for (uint32_t i = 0; i < count; ++i) {
        if (!resolve_family_in_collection(t, col, name, sans ? map_weight(i) : weight, true, &found[i])) {
            while (i) drop_slot(&found[--i]);
            return false;
        }
        if (col != t->sys_col) {
            col->lpVtbl->AddRef(col);
            found[i].collection = col; // MapCharacters must use the private font for covered glyphs.
        }
    }
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t slot = sans ? i : face;
        drop_slot(&t->slots[slot]);
        t->slots[slot] = found[i];
        t->slot_rev[slot]++;
    }
    t->atlas_full = true;
    return true;
}
