// Checks `secrets.m` against a Keychain made of a dictionary. The four calls into Security are
// renamed before the header is read, so nothing here can reach a real Keychain or ask anything:
//
//     clang -fobjc-arc -Wall -Wextra -framework Foundation desktop/src/client/secrets_check.m -o check && ./check
//
// It is linked without Security, so a call that was missed does not link.
#define SecItemCopyMatching pretend_copy
#define SecItemAdd pretend_add
#define SecItemUpdate pretend_update
#define SecItemDelete pretend_delete
#include "secrets.m"

// The constants live in Security too.
const CFStringRef kSecClass = CFSTR("class"), kSecClassGenericPassword = CFSTR("genp"), kSecAttrService = CFSTR("svce"), kSecAttrAccount = CFSTR("acct");
const CFStringRef kSecReturnData = CFSTR("r_Data"), kSecValueData = CFSTR("v_Data"), kSecAttrLabel = CFSTR("labl");

static bool quiet;
bool t3_shell_is_quiet(void) { return quiet; }

static NSMutableDictionary<NSString *, NSData *> *items;
static OSStatus answer;  // what macOS says to the next calls
static int calls;

static NSString *name_of(CFDictionaryRef q) { return ((__bridge NSDictionary *)q)[(__bridge id)kSecAttrAccount]; }
OSStatus pretend_copy(CFDictionaryRef q, CFTypeRef *out) {
    calls++;
    if (answer) return answer;
    NSData *d = items[name_of(q)];
    if (!d) return errSecItemNotFound;
    *out = CFBridgingRetain(d);
    return errSecSuccess;
}
OSStatus pretend_add(CFDictionaryRef q, CFTypeRef *out) {
    (void)out; calls++;
    if (answer) return answer;
    if (items[name_of(q)]) return errSecDuplicateItem;
    items[name_of(q)] = ((__bridge NSDictionary *)q)[(__bridge id)kSecValueData];
    return errSecSuccess;
}
OSStatus pretend_update(CFDictionaryRef q, CFDictionaryRef v) {
    calls++;
    if (answer) return answer;
    if (!items[name_of(q)]) return errSecItemNotFound;
    items[name_of(q)] = ((__bridge NSDictionary *)v)[(__bridge id)kSecValueData];
    return errSecSuccess;
}
OSStatus pretend_delete(CFDictionaryRef q) {
    calls++;
    if (answer) return answer;
    if (!items[name_of(q)]) return errSecItemNotFound;
    [items removeObjectForKey:name_of(q)];
    return errSecSuccess;
}

static int failed;
static void check(const char *what, bool ok) { if (!ok) failed++; printf("%s %s\n", ok ? "ok  " : "FAIL", what); }
#define S(s) (const uint8_t *)(s), strlen(s)
static char got[64];
static int64_t load(const char *store, const char *id, bool again) {
    memset(got, 0, sizeof got);
    return t3_shell_secret_read(S(store), S(id), again, (uint8_t *)got, sizeof got - 1);
}
static int32_t save(const char *store, const char *id, const char *secret, bool again) { return t3_shell_secret_write(S(store), S(id), again, S(secret)); }
// What a new start of the app knows.
static void restart(void) { held = nil; home = nil; trouble = unwritten = errSecSuccess; calls = 0; }

int main(void) {
    @autoreleasepool {
        items = [NSMutableDictionary dictionary];
        check("nothing is there at first", load("/a", "one", false) == 0);
        check("two sessions are kept", save("/a", "one", "1st", true) == 0 && save("/a", "two", "2nd", true) == 0);
        check("in one item", items.count == 1);
        restart();
        check("both are there after a restart", load("/a", "one", false) == 3 && !strcmp(got, "1st") && load("/a", "two", false) == 3 && !strcmp(got, "2nd"));
        check("and the Keychain was asked once for both", calls == 1);
        check("another Bloodcode home has its own", load("/b", "one", false) == 0 && save("/b", "one", "other", true) == 0 && items.count == 2);
        check("and does not mix with the first", load("/a", "one", false) == 3 && !strcmp(got, "1st"));

        restart(); answer = errSecUserCanceled;
        check("a refusal is passed on", load("/a", "one", false) == errSecUserCanceled && calls == 1);
        check("nobody is asked again for the next machine", load("/a", "two", false) == errSecUserCanceled && calls == 1);
        check("nor to forget one", save("/a", "two", "", false) == errSecUserCanceled && calls == 1);
        check("until the user wants it", load("/a", "one", true) == errSecUserCanceled && calls == 2);
        check("a session that cannot be saved does not replace the others", save("/a", "three", "3rd", true) == errSecUserCanceled && items.count == 2);
        answer = errSecSuccess;
        check("then all are there", load("/a", "one", true) == 3 && load("/a", "two", false) == 3 && calls == 4);
        calls = 0; answer = errSecInteractionNotAllowed;
        check("a write to a locked Keychain fails", save("/a", "one", "new", false) == errSecInteractionNotAllowed && calls == 1);
        check("and is not tried again by itself", save("/a", "one", "newer", false) == errSecInteractionNotAllowed && calls == 1);
        check("the old one stays", load("/a", "one", false) == 3 && !strcmp(got, "1st"));
        answer = errSecSuccess;
        check("the user's next try goes through", save("/a", "one", "new", true) == 0 && save("/a", "one", "newer", false) == 0 && load("/a", "one", false) == 5);

        calls = 0;
        check("writing the same again asks nothing", save("/a", "one", "newer", false) == 0 && calls == 0);
        check("one can be forgotten", save("/a", "one", "", false) == 0 && load("/a", "one", false) == 0 && load("/a", "two", false) == 3);
        check("with the last one the item goes", save("/a", "two", "", false) == 0 && items.count == 1);
        items[@"/a"] = [@"not json" dataUsingEncoding:NSUTF8StringEncoding];
        restart();
        check("a damaged item cannot be overwritten", load("/a", "one", false) == errSecDecode && save("/a", "one", "1st", true) == errSecDecode);
        [items removeObjectForKey:@"/a"];
        check("after the damaged item is removed the next explicit try succeeds", save("/a", "one", "1st", true) == 0 && load("/a", "one", false) == 3);
        check("the item is independent of T3", [item(@"/a")[(__bridge id)kSecAttrService] isEqualToString:@"Bloodcode machine sessions"]);
        check("the account and a machine survive a restart", save("/a", "relay-account", "relay", true) == 0);
        restart();
        check("the relay and machine can be forgotten independently", load("/a", "relay-account", false) == 5 && !strcmp(got, "relay") && save("/a", "relay-account", "", false) == 0 && load("/a", "one", false) == 3);
        restart(); quiet = true;
        check("a window check never gets to the Keychain", load("/a", "one", true) == errSecNotAvailable && save("/a", "one", "x", true) == errSecNotAvailable && calls == 0);
        quiet = false;
        check("a session longer than the room is an error", t3_shell_secret_read(S("/a"), S("one"), 0, (uint8_t *)got, 2) == errSecBufferTooSmall);
    }
    printf(failed ? "%d failed\n" : "all passed\n", failed);
    return failed != 0;
}
