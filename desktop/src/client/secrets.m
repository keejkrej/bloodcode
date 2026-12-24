// The sessions with other machines, as one generic password in the user's login Keychain. One and
// not one per machine, because macOS asks about each item: an app that is signed ad hoc is known
// by its hash, so every new build is another app to the Keychain and the user is asked again.
// It is read once and kept in memory, and after a refusal nobody is asked until the user wants it.
// Called from any thread. A call can wait for the user's answer, so none may hold up the window.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>

bool t3_shell_is_quiet(void);

static pthread_mutex_t gate = PTHREAD_MUTEX_INITIALIZER;
// The sessions by machine, for the Bloodcode home `home`; nil until they have been read.
static NSMutableDictionary<NSString *, NSString *> *held;
static NSString *home;
// Why they could not be read the last time, and written.
static OSStatus trouble, unwritten;

static NSString *text(const uint8_t *at, uint64_t len) { return [[NSString alloc] initWithBytes:at length:len encoding:NSUTF8StringEncoding]; }

static NSMutableDictionary *item(NSString *store) {
    return [@{ (id)kSecClass : (id)kSecClassGenericPassword, (id)kSecAttrService : @"Bloodcode machine sessions", (id)kSecAttrAccount : store } mutableCopy];
}

static OSStatus open_store(NSString *store, bool ask_again) {
    // A window check must never reach the user's Keychain, whatever asked for it.
    if (!store || t3_shell_is_quiet()) return errSecNotAvailable;
    if (![store isEqualToString:home]) { home = store; held = nil; trouble = unwritten = errSecSuccess; }
    if (held) return errSecSuccess;
    if (trouble != errSecSuccess && !ask_again) return trouble;
    NSMutableDictionary *q = item(store);
    q[(id)kSecReturnData] = @YES;
    CFTypeRef found = NULL;
    trouble = SecItemCopyMatching((__bridge CFDictionaryRef)q, &found);
    NSData *data = CFBridgingRelease(found);
    if (trouble == errSecItemNotFound) { trouble = errSecSuccess; held = [NSMutableDictionary dictionary]; }
    if (trouble != errSecSuccess || held) return trouble;
    // A damaged or unrecognized item must not be overwritten as if it were empty.
    id all = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    if (![all isKindOfClass:NSDictionary.class]) return trouble = errSecDecode;
    for (id k in all) {
        if (![k isKindOfClass:NSString.class] || ![all[k] isKindOfClass:NSString.class]) return trouble = errSecDecode;
    }
    held = [all mutableCopy];
    return errSecSuccess;
}

// Writes `next` down, and only then takes it for what there is.
static OSStatus keep(NSMutableDictionary *next) {
    NSMutableDictionary *q = item(home);
    if (next.count == 0) {
        OSStatus st = SecItemDelete((__bridge CFDictionaryRef)q);
        if (st == errSecItemNotFound) st = errSecSuccess;
        if (st == errSecSuccess) held = next;
        return st;
    }
    NSData *body = [NSJSONSerialization dataWithJSONObject:next options:NSJSONWritingSortedKeys error:nil];
    if (!body) return errSecParam;
    NSDictionary *value = @{ (id)kSecValueData : body };
    OSStatus st = SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef)value);
    if (st == errSecItemNotFound) {
        [q addEntriesFromDictionary:value];
        q[(id)kSecAttrLabel] = @"Bloodcode machine sessions";
        st = SecItemAdd((__bridge CFDictionaryRef)q, NULL);
    }
    if (st == errSecSuccess) held = next;
    return st;
}

// The length of the session with machine `id`, 0 when there is none, or the Keychain's error.
int64_t t3_shell_secret_read(const uint8_t *store, uint64_t store_len, const uint8_t *id, uint64_t id_len, int32_t ask_again, uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        pthread_mutex_lock(&gate);
        int64_t n = open_store(text(store, store_len), ask_again != 0);
        NSString *who = text(id, id_len);
        NSData *data = n == 0 && who ? [held[who] dataUsingEncoding:NSUTF8StringEncoding] : nil;
        if (data.length > cap) n = errSecBufferTooSmall;
        else if (data) { memcpy(out, data.bytes, data.length); n = (int64_t)data.length; }
        pthread_mutex_unlock(&gate);
        return n;
    }
}

// Keeps `secret`, or forgets the machine when it is empty. 0, or the Keychain's error.
int32_t t3_shell_secret_write(const uint8_t *store, uint64_t store_len, const uint8_t *id, uint64_t id_len, int32_t ask_again, const uint8_t *secret, uint64_t size) {
    @autoreleasepool {
        pthread_mutex_lock(&gate);
        OSStatus st = open_store(text(store, store_len), ask_again != 0);
        NSString *who = text(id, id_len), *what = text(secret, size);
        if (st == errSecSuccess && (!who || !what)) st = errSecParam;
        if (st == errSecSuccess) {
            NSMutableDictionary *next = [held mutableCopy];
            if (size > 0) next[who] = what; else [next removeObjectForKey:who];
            if (![next isEqual:held]) st = unwritten && !ask_again ? unwritten : (unwritten = keep(next));
        }
        pthread_mutex_unlock(&gate);
        return st;
    }
}
