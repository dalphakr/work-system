#import <AppKit/AppKit.h>
#import <objc/runtime.h>

// 0 quits now, 1 cancels while the app asks, 2 answers later through ws_reply_terminate.
static uint8_t (*askQuit)(bool system);

@interface WorkSystemTermination : NSObject
@end

@implementation WorkSystemTermination
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  // Logout, restart and shutdown send a quit reason. Cancelling those would cancel the
  // logout, so the app answers macOS after it has confirmed and stopped its work.
  NSAppleEventDescriptor *event = NSAppleEventManager.sharedAppleEventManager.currentAppleEvent;
  bool system = [event paramDescriptorForKeyword:kAEQuitReason] != nil;
  switch (askQuit(system)) {
    case 0: return NSTerminateNow;
    case 2: return NSTerminateLater;
    default: return NSTerminateCancel;
  }
}
@end

// AppKit sends menu, Dock and Apple-event quits to the application delegate.
// Tao installs its own delegate and does not implement this optional method.
bool ws_install_quit_handler(uint8_t (*callback)(bool)) {
  id<NSApplicationDelegate> delegate = NSApp.delegate;
  SEL selector = @selector(applicationShouldTerminate:);
  if (!delegate || [delegate respondsToSelector:selector]) return false;
  Method handler = class_getInstanceMethod(WorkSystemTermination.class, selector);
  if (!class_addMethod(object_getClass(delegate), selector,
                       method_getImplementation(handler), method_getTypeEncoding(handler))) {
    return false;
  }
  askQuit = callback;
  // Refresh the optional delegate methods cached by NSApplication.
  NSApp.delegate = nil;
  NSApp.delegate = delegate;
  return true;
}

void ws_reply_terminate(bool proceed) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [NSApp replyToApplicationShouldTerminate:proceed];
  });
}

// The launch error alert runs before the app event loop. AppKit disables menu items whose
// target does not work in a modal session, so the app menu and ⌘Q would do nothing, and a
// quit Apple event (Dock, logout, shutdown) would not reach the alert. Each ends the alert,
// which quits the app the same way as its Quit button.
@interface WorkSystemLaunchErrorQuit : NSObject
@end

@implementation WorkSystemLaunchErrorQuit
- (BOOL)worksWhenModal {
  return YES;
}
- (void)quit:(id)sender {
  [NSApp stopModal];
}
- (void)handleQuit:(NSAppleEventDescriptor *)event withReply:(NSAppleEventDescriptor *)reply {
  [NSApp stopModal];
}
@end

static void retargetQuitItems(NSMenu *menu, WorkSystemLaunchErrorQuit *quit) {
  for (NSMenuItem *item in menu.itemArray) {
    if (item.action == @selector(terminate:)) {
      item.target = quit;
      item.action = @selector(quit:);
    }
    if (item.submenu) retargetQuitItems(item.submenu, quit);
  }
}

// Shown instead of aborting when the app cannot finish launching.
void ws_show_launch_error(const char *title, const char *message) {
  WorkSystemLaunchErrorQuit *quit = [WorkSystemLaunchErrorQuit new];
  retargetQuitItems(NSApp.mainMenu, quit);
  [NSAppleEventManager.sharedAppleEventManager setEventHandler:quit
                                                   andSelector:@selector(handleQuit:withReply:)
                                                 forEventClass:kCoreEventClass
                                                    andEventID:kAEQuitApplication];
  NSAlert *alert = [NSAlert new];
  alert.alertStyle = NSAlertStyleCritical;
  alert.messageText = [NSString stringWithUTF8String:title] ?: @"";
  alert.informativeText = [NSString stringWithUTF8String:message] ?: @"";
  [alert addButtonWithTitle:@"Quit"];
  [NSApp activateIgnoringOtherApps:YES];
  [alert runModal];
}
