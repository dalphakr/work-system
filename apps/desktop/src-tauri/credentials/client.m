#import "protocol.h"
#import <Security/Security.h>

static void request(void (^perform)(id<WSRegistrationVault>)) {
  NSXPCConnection *connection = [[NSXPCConnection alloc] initWithServiceName:@WS_VAULT_ID];
  [connection setCodeSigningRequirement:WS_REQUIREMENT(WS_VAULT_ID)];
  connection.remoteObjectInterface = [NSXPCInterface interfaceWithProtocol:@protocol(WSRegistrationVault)];
  [connection resume];
  id<WSRegistrationVault> proxy = [connection synchronousRemoteObjectProxyWithErrorHandler:^(NSError *error) { (void)error; }];
  perform(proxy);
  [connection invalidate];
}

char *ws_registration_list(void) {
  @autoreleasepool {
    __block char *rows = NULL;
    request(^(id<WSRegistrationVault> proxy) {
      [proxy listWithReply:^(NSString *json) { if (json) rows = strdup(json.UTF8String); }];
    });
    return rows;
  }
}

char *ws_registration_read(const char *key, OSStatus *status) {
  @autoreleasepool {
    *status = errSecNotAvailable;
    __block char *value = NULL;
    request(^(id<WSRegistrationVault> proxy) {
      [proxy read:@(key) interactive:NO reply:^(int result, NSString *json) {
        *status = result;
        if (result == errSecSuccess && json) value = strdup(json.UTF8String);
      }];
    });
    return value;
  }
}

int ws_registration_write(const char *key, const char *json) {
  @autoreleasepool {
    __block int status = errSecNotAvailable;
    request(^(id<WSRegistrationVault> proxy) {
      [proxy write:@(key) record:json ? @(json) : nil reply:^(int result) { status = result; }];
    });
    return status;
  }
}

void ws_registrations_free(char *data) { free(data); }
