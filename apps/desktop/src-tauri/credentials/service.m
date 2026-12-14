#import "protocol.h"
#import <Security/Security.h>

extern char *ws_registration_list(void);
extern char *ws_registration_read(const char *, OSStatus *);
extern int ws_registration_write(const char *, const char *);

static NSString *takeString(char *text) {
  if (!text) return nil;
  NSString *result = [NSString stringWithUTF8String:text];
  free(text);
  return result;
}

@interface WSRegistrationService : NSObject <NSXPCListenerDelegate, WSRegistrationVault>
@end
@implementation WSRegistrationService
- (BOOL)listener:(NSXPCListener *)listener shouldAcceptNewConnection:(NSXPCConnection *)peer {
  [peer setCodeSigningRequirement:WS_REQUIREMENT(WS_CLIENT_ID)];
  peer.exportedInterface = [NSXPCInterface interfaceWithProtocol:@protocol(WSRegistrationVault)];
  peer.exportedObject = self;
  [peer resume];
  return YES;
}
- (void)listWithReply:(void (^)(NSString *))reply {
  reply(takeString(ws_registration_list()));
}
- (void)read:(NSString *)key interactive:(BOOL)interactive reply:(void (^)(int, NSString *))reply {
  // Retain the existing XPC selector but never let a caller enable a prompt.
  (void)interactive;
  OSStatus status = errSecParam;
  NSString *value = key ? takeString(ws_registration_read(key.UTF8String, &status)) : nil;
  reply(status, value);
}
- (void)write:(NSString *)key record:(NSString *)record reply:(void (^)(int))reply {
  reply(key ? ws_registration_write(key.UTF8String, record.UTF8String) : errSecParam);
}
@end

int main(void) {
  @autoreleasepool {
    NSXPCListener *listener = NSXPCListener.serviceListener;
    __attribute__((objc_precise_lifetime)) WSRegistrationService *service = [WSRegistrationService new];
    listener.delegate = service;
    [listener resume];
  }
  return 0;
}
