// Exercise the real registration code without opening or changing a user's keychain.
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>
#import <assert.h>

static OSStatus failure;
static unsigned reads, adds, updates, deletes;
static void checkPolicy(CFDictionaryRef query) {
  Boolean allowed = true;
  assert(SecKeychainGetUserInteractionAllowed(&allowed) == errSecSuccess && !allowed);
  LAContext *context = ((__bridge NSDictionary *)query)[(__bridge id)kSecUseAuthenticationContext];
  assert(context.interactionNotAllowed);
}

static OSStatus fakeCopy(CFDictionaryRef q, CFTypeRef *output) {
  checkPolicy(q);
  reads++;
  if (failure) return failure;
  *output = CFBridgingRetain([@"{}" dataUsingEncoding:NSUTF8StringEncoding]);
  return errSecSuccess;
}
static OSStatus fakeUpdate(CFDictionaryRef q, CFDictionaryRef attrs) {
  checkPolicy(q);
  updates++;
  return failure;
}
static OSStatus fakeAdd(CFDictionaryRef q, CFTypeRef *output) {
  checkPolicy(q);
  adds++;
  return errSecSuccess;
}
static OSStatus fakeDelete(CFDictionaryRef q) {
  checkPolicy(q);
  deletes++;
  return failure;
}

#define SecItemCopyMatching fakeCopy
#define SecItemUpdate fakeUpdate
#define SecItemAdd fakeAdd
#define SecItemDelete fakeDelete
#import "../src-tauri/src/credentials.m"

int main(void) {
  @autoreleasepool {
    for (NSNumber *previous in @[@YES, @NO]) {
      assert(!SecKeychainSetUserInteractionAllowed(previous.boolValue));
      for (NSNumber *denied in @[@(errSecInteractionNotAllowed), @(errSecAuthFailed),
                                  @(errSecInteractionRequired), @(errSecUserCanceled)]) {
        reads = adds = updates = deletes = 0;
        failure = denied.intValue;
        OSStatus status = 0;
        assert(!ws_registration_list());
        assert(!ws_registration_read("{}", &status) && status == failure);
        assert(ws_registration_write("{}", "{}") == failure);
        assert(ws_registration_write("{}", NULL) == failure);
        assert(reads == 2 && updates == 1 && !adds && deletes == 1);
        Boolean restored = !previous.boolValue;
        assert(!SecKeychainGetUserInteractionAllowed(&restored) && restored == previous.boolValue);
        failure = errSecItemNotFound;
        assert(!ws_registration_write("{}", "{}") && adds == 1);
        failure = errSecSuccess;
        char *record = ws_registration_read("{}", &status);
        assert(record && !strcmp(record, "{}") && !status);
        ws_registrations_free(record);
      }
    }
  }
  return 0;
}
