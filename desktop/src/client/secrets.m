// The sessions with other machines, as generic passwords in the user's login Keychain. Called from
// any thread: the Security framework allows that.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <stdint.h>
#include <string.h>

bool t3_shell_is_quiet(void);

static NSMutableDictionary *query(const uint8_t *account, uint64_t len) {
    NSString *name = [[NSString alloc] initWithBytes:account length:len encoding:NSUTF8StringEncoding];
    // A window check must never reach the user's Keychain, whatever asked for it.
    if (!name || t3_shell_is_quiet()) return nil;
    return [@{ (id)kSecClass : (id)kSecClassGenericPassword, (id)kSecAttrService : @"T3 Code machine session", (id)kSecAttrAccount : name } mutableCopy];
}

// The length of the secret, 0 when there is none.
uint64_t t3_shell_secret_read(const uint8_t *account, uint64_t len, uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        NSMutableDictionary *q = query(account, len);
        if (!q) return 0;
        q[(id)kSecReturnData] = @YES;
        CFTypeRef found = NULL;
        if (SecItemCopyMatching((__bridge CFDictionaryRef)q, &found) != errSecSuccess || !found) return 0;
        NSData *data = CFBridgingRelease(found);
        if (data.length > cap) return 0;
        memcpy(out, data.bytes, data.length);
        return data.length;
    }
}

int32_t t3_shell_secret_write(const uint8_t *account, uint64_t len, const uint8_t *secret, uint64_t size) {
    @autoreleasepool {
        NSMutableDictionary *q = query(account, len);
        if (!q) return 0;
        NSDictionary *value = @{ (id)kSecValueData : [NSData dataWithBytes:secret length:size] };
        OSStatus st = SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef)value);
        if (st == errSecItemNotFound) {
            [q addEntriesFromDictionary:value];
            q[(id)kSecAttrLabel] = @"T3 Code machine session";
            st = SecItemAdd((__bridge CFDictionaryRef)q, NULL);
        }
        return st == errSecSuccess;
    }
}

int32_t t3_shell_secret_delete(const uint8_t *account, uint64_t len) {
    @autoreleasepool {
        NSMutableDictionary *q = query(account, len);
        return q && SecItemDelete((__bridge CFDictionaryRef)q) == errSecSuccess;
    }
}
