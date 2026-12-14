#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

@interface WorkSystemRegistrationAccess : NSObject
@end
@implementation WorkSystemRegistrationAccess
@end

#ifdef WS_TEAM_ID
// Items saved by internally signed releases stay owned by their signer, so a Developer ID
// release could list them but never read, update or remove them. It starts its own store.
#define WS_REGISTRATION_STORE @".registrations.developer-id.v1"
#else
#define WS_REGISTRATION_STORE @".registrations.v1"
#endif

// Legacy file keychains can ask for item access even with a noninteractive
// LAContext. Serialize every operation, including metadata reads and writes,
// while the Security framework's UI policy is scoped to this helper.
static OSStatus withoutInteraction(OSStatus (^operation)(void)) {
  @synchronized (WorkSystemRegistrationAccess.class) {
    Boolean previous = false;
    OSStatus status = SecKeychainGetUserInteractionAllowed(&previous);
    if (status != errSecSuccess) return status;
    status = SecKeychainSetUserInteractionAllowed(false);
    if (status != errSecSuccess) return status;
    @try {
      return operation();
    } @finally {
      SecKeychainSetUserInteractionAllowed(previous);
    }
  }
}

static NSMutableDictionary *query(void) {
  NSString *bundle = NSBundle.mainBundle.bundleIdentifier ?: @"app.work-system.desktop.development";
  LAContext *context = [LAContext new];
  context.interactionNotAllowed = YES;
  return [@{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
            (__bridge id)kSecUseAuthenticationContext: context,
            (__bridge id)kSecAttrService: [bundle stringByAppendingString:WS_REGISTRATION_STORE]} mutableCopy];
}

static OSStatus copyRegistration(NSDictionary *q, CFTypeRef *result) {
  return withoutInteraction(^OSStatus {
    return SecItemCopyMatching((__bridge CFDictionaryRef)q, result);
  });
}

static char *jsonString(id object) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:NULL];
  NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  return json ? strdup(json.UTF8String) : NULL;
}

// Listing accounts and checking public release metadata never requires a session secret.
char *ws_registration_list(void) {
  @autoreleasepool {
    NSMutableDictionary *q = query();
    q[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitAll;
    q[(__bridge id)kSecReturnAttributes] = @YES;
    CFTypeRef result = NULL;
    OSStatus status = copyRegistration(q, &result);
    if (status == errSecItemNotFound) return strdup("[]");
    if (status != errSecSuccess) return NULL;
    NSArray *items = CFBridgingRelease(result);
    NSMutableArray *rows = [NSMutableArray new];
    for (NSDictionary *item in items) {
      NSString *account = item[(__bridge id)kSecAttrAccount];
      if (![account isKindOfClass:NSString.class]) return NULL;
      id key = [NSJSONSerialization JSONObjectWithData:[account dataUsingEncoding:NSUTF8StringEncoding]
                                                options:0 error:NULL];
      if (![key isKindOfClass:NSDictionary.class]) return NULL;
      NSMutableDictionary *row = [key mutableCopy];
      NSData *attrs = item[(__bridge id)kSecAttrGeneric];
      if (attrs.length) {
        id summary = [NSJSONSerialization JSONObjectWithData:attrs options:0 error:NULL];
        if (![summary isKindOfClass:NSDictionary.class]) return NULL;
        for (NSString *field in @[@"workspaceName", @"memberEmail", @"slot"]) {
          if ([summary[field] isKindOfClass:NSString.class]) row[field] = summary[field];
        }
        if ([summary[@"signedIn"] isKindOfClass:NSNumber.class]) {
          row[@"signedIn"] = summary[@"signedIn"];
        }
        if ([summary[@"serverIdentity"] isKindOfClass:NSDictionary.class]) {
          row[@"serverIdentity"] = summary[@"serverIdentity"];
        }
        if ([summary[@"verifiedOrigins"] isKindOfClass:NSArray.class]) {
          row[@"verifiedOrigins"] = summary[@"verifiedOrigins"];
        }
      }
      [rows addObject:row];
    }
    return jsonString(rows);
  }
}

char *ws_registration_read(const char *key, OSStatus *status) {
  @autoreleasepool {
    NSMutableDictionary *q = query();
    q[(__bridge id)kSecAttrAccount] = @(key);
    q[(__bridge id)kSecReturnData] = @YES;
    CFTypeRef result = NULL;
    *status = copyRegistration(q, &result);
    if (*status != errSecSuccess) return NULL;
    NSData *data = CFBridgingRelease(result);
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return json ? strdup(json.UTF8String) : NULL;
  }
}

static int writeRegistration(const char *key, const char *json) {
  @autoreleasepool {
    NSMutableDictionary *q = query();
    q[(__bridge id)kSecAttrAccount] = @(key);
    if (!json) {
      OSStatus status = SecItemDelete((__bridge CFDictionaryRef)q);
      return status == errSecItemNotFound ? errSecSuccess : status;
    }
    NSData *data = [@(json) dataUsingEncoding:NSUTF8StringEncoding];
    NSDictionary *row = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![row isKindOfClass:NSDictionary.class]) return errSecParam;
    NSMutableDictionary *summary = [NSMutableDictionary new];
    for (NSString *field in @[@"workspaceName", @"memberEmail", @"slot"]) {
      if ([row[field] isKindOfClass:NSString.class]) summary[field] = row[field];
    }
    BOOL signedIn = [row[@"cookie"] isKindOfClass:NSString.class] && [row[@"cookie"] length] > 0;
    summary[@"signedIn"] = @(signedIn);
    if ([row[@"serverIdentity"] isKindOfClass:NSDictionary.class]) {
      summary[@"serverIdentity"] = row[@"serverIdentity"];
    }
    if ([row[@"verifiedOrigins"] isKindOfClass:NSArray.class]) {
      summary[@"verifiedOrigins"] = row[@"verifiedOrigins"];
    }
    NSData *metadata = [NSJSONSerialization dataWithJSONObject:summary options:0 error:NULL];
    if (!metadata) return errSecParam;
    NSDictionary *update = @{(__bridge id)kSecValueData:data, (__bridge id)kSecAttrGeneric:metadata};
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef)update);
    if (status != errSecItemNotFound) return status;
    NSMutableDictionary *newItem = [q mutableCopy];
    [newItem addEntriesFromDictionary:update];
    newItem[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;
    status = SecItemAdd((__bridge CFDictionaryRef)newItem, NULL);
    if (status != errSecDuplicateItem) return status;
    return SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef)update);
  }
}

int ws_registration_write(const char *key, const char *json) {
  return withoutInteraction(^OSStatus {
    return writeRegistration(key, json);
  });
}

void ws_registrations_free(char *data) { free(data); }
