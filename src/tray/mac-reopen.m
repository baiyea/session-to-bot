#import <AppKit/AppKit.h>
#include <node_api.h>

// Finder delivers reopen to the bundle executable, not the TrayJS child process.
@interface STBApplicationDelegate : NSObject <NSApplicationDelegate>
@property BOOL reopened;
@end

@implementation STBApplicationDelegate
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
    self.reopened = YES;
    return NO;
}
@end

static STBApplicationDelegate *delegate;

static napi_value pollEvents(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        NSEvent *event;
        while ((event = [NSApp nextEventMatchingMask:NSEventMaskAny
                                           untilDate:NSDate.distantPast
                                              inMode:NSDefaultRunLoopMode
                                             dequeue:YES])) {
            [NSApp sendEvent:event];
        }
        napi_value result;
        napi_get_boolean(env, delegate.reopened, &result);
        delegate.reopened = NO;
        return result;
    }
}

NAPI_MODULE_INIT() {
    @autoreleasepool {
        [NSApplication sharedApplication];
        delegate = [STBApplicationDelegate new];
        NSApp.delegate = delegate;
        [NSApp finishLaunching];
        napi_value poll;
        napi_create_function(env, "pollEvents", NAPI_AUTO_LENGTH, pollEvents, NULL, &poll);
        return poll;
    }
}
