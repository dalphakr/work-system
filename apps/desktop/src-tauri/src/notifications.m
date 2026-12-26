#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>

typedef void (*ClickHandler)(const char *, const char *);

@interface WorkSystemNotifications : NSObject <UNUserNotificationCenterDelegate>
@property(nonatomic) ClickHandler click;
@end

@implementation WorkSystemNotifications
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)note
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
  UNNotificationPresentationOptions options =
    UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList;
  if (note.request.content.sound) options |= UNNotificationPresentationOptionSound;
  completion(options);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completion {
  NSDictionary *data = response.notification.request.content.userInfo;
  if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier] &&
      [data[@"scope"] isKindOfClass:[NSString class]] && [data[@"id"] isKindOfClass:[NSString class]]) {
    self.click([data[@"scope"] UTF8String], [data[@"id"] UTF8String]);
  }
  completion();
}
@end

static BOOL hasAppBundle(void) {
  return [NSBundle.mainBundle.bundleURL.pathExtension isEqualToString:@"app"];
}

void ws_notification_setup(ClickHandler callback) {
  if (!hasAppBundle()) return;
  static WorkSystemNotifications *delegate;
  delegate = [[WorkSystemNotifications alloc] init];
  delegate.click = callback;
  UNUserNotificationCenter.currentNotificationCenter.delegate = delegate;
}

int ws_notification_status(void) {
  if (!hasAppBundle()) return -1;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  __block int status = -1;
  [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
    switch (settings.authorizationStatus) {
      case UNAuthorizationStatusNotDetermined: status = 2; break;
      case UNAuthorizationStatusDenied: status = 0; break;
      case UNAuthorizationStatusAuthorized:
      case UNAuthorizationStatusProvisional: status = 1; break;
      default: break;
    }
    dispatch_semaphore_signal(done);
  }];
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC))) return -1;
  return status;
}

bool ws_notification_open_settings(void) {
  if (!hasAppBundle() || !NSBundle.mainBundle.bundleIdentifier) return false;
  NSURLComponents *url = [NSURLComponents componentsWithString:@"x-apple.systempreferences:com.apple.Notifications-Settings.extension"];
  url.queryItems = @[[NSURLQueryItem queryItemWithName:@"id" value:NSBundle.mainBundle.bundleIdentifier]];
  return [NSWorkspace.sharedWorkspace openURL:url.URL];
}

int ws_notification_request(void) {
  if (!hasAppBundle()) return -1;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  __block int status = 0;
  [UNUserNotificationCenter.currentNotificationCenter
    requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionBadge | UNAuthorizationOptionSound
    completionHandler:^(BOOL granted, NSError *error) {
      status = error ? -1 : granted;
      dispatch_semaphore_signal(done);
    }];
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  return status;
}

void ws_notification_deliver(const char *scope, const char *identifier, const char *title, const char *body, bool sound) {
  if (!hasAppBundle()) return;
  @autoreleasepool {
    NSString *account = @(scope), *note = @(identifier);
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @(title);
    content.body = @(body);
    if (sound) content.sound = UNNotificationSound.defaultSound;
    content.userInfo = @{@"scope":account, @"id":note};
    NSString *key = [NSString stringWithFormat:@"%@/%@", account, note];
    UNNotificationRequest *req = [UNNotificationRequest requestWithIdentifier:key content:content trigger:nil];
    [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:req withCompletionHandler:nil];
  }
}

void ws_notification_remove(const char *scope, const char *identifier) {
  if (!hasAppBundle()) return;
  @autoreleasepool {
    NSString *key = [NSString stringWithFormat:@"%@/%@", @(scope), @(identifier)];
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center removePendingNotificationRequestsWithIdentifiers:@[key]];
    [center removeDeliveredNotificationsWithIdentifiers:@[key]];
  }
}

void ws_notification_clear(const char *scope) {
  if (!hasAppBundle()) return;
  NSString *account = @(scope);
  UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
  [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *items) {
    NSMutableArray *ids = [NSMutableArray new];
    for (UNNotification *item in items)
      if ([item.request.content.userInfo[@"scope"] isEqual:account]) [ids addObject:item.request.identifier];
    [center removeDeliveredNotificationsWithIdentifiers:ids];
  }];
}

void ws_notification_badge(unsigned int count) {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSApp.dockTile.badgeLabel = count ? [NSString stringWithFormat:@"%u", count] : nil;
  });
}
