#import <Foundation/Foundation.h>

// Both sides authenticate the sender of each XPC message before the selector runs.
#ifndef WS_CLIENT_ID
#define WS_CLIENT_ID "app.work-system.desktop"
#endif
#define WS_VAULT_ID WS_CLIENT_ID ".credentials"
#define WS_REQUIREMENT(identifier) @"identifier \"" identifier "\" and certificate leaf = H\"" WS_CERTIFICATE "\"" \
  " and !(entitlement[\"com.apple.security.get-task-allow\"] exists)" \
  " and !(entitlement[\"com.apple.security.cs.allow-dyld-environment-variables\"] exists)" \
  " and !(entitlement[\"com.apple.security.cs.disable-library-validation\"] exists)"

@protocol WSRegistrationVault
- (void)listWithReply:(void (^)(NSString *))reply;
- (void)read:(NSString *)key interactive:(BOOL)interactive reply:(void (^)(int, NSString *))reply;
- (void)write:(NSString *)key record:(NSString *)record reply:(void (^)(int))reply;
@end
