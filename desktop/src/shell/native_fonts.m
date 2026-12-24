// The font families that are installed, for the lists in Settings > Appearance.
#import <AppKit/AppKit.h>
#include <stdint.h>
#include <string.h>

// Writes the names in the order of the system's font lists, each on a line of its own, and returns
// their length. A name that does not fit any more is left out, and so are the system's hidden ones.
uint64_t t3_shell_font_names(uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        NSArray<NSString *> *all = [NSFontManager.sharedFontManager.availableFontFamilies sortedArrayUsingSelector:@selector(localizedStandardCompare:)];
        uint64_t n = 0;
        for (NSString *name in all) {
            if ([name hasPrefix:@"."]) continue;
            NSData *text = [name dataUsingEncoding:NSUTF8StringEncoding];
            if (text.length == 0 || n + text.length + 1 > cap) continue;
            memcpy(out + n, text.bytes, text.length);
            n += text.length;
            out[n++] = '\n';
        }
        return n;
    }
}
