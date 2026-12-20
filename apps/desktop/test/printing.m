// Exercise the real parser and sheet lifecycle without starting NSApplication,
// creating a printer session, reading a workspace or presenting any UI.
#import "../src-tauri/src/printing.m"
#import <assert.h>

static NSString *samplePDF(NSDictionary *security) {
    NSMutableData *data = [NSMutableData data];
    CGDataConsumerRef sink = CGDataConsumerCreateWithCFData((__bridge CFMutableDataRef)data);
    CGContextRef context = CGPDFContextCreate(sink, NULL, (__bridge CFDictionaryRef)security);
    for (int n = 0; n < 2; ++n) {
        CGPDFContextBeginPage(context, NULL);
        CGContextFillRect(context, CGRectMake(10, 10, 100 + n, 50));
        CGPDFContextEndPage(context);
    }
    CGPDFContextClose(context);
    CGContextRelease(context);
    CGDataConsumerRelease(sink);
    return [data base64EncodedStringWithOptions:0];
}

static NSString *sampleImage(CFStringRef type, int orientation) {
    NSMutableData *data = [NSMutableData data];
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGContextRef bitmap = CGBitmapContextCreate(NULL, 80, 40, 8, 0, rgb, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGContextFillRect(bitmap, CGRectMake(0, 0, 40, 40));
    CGImageRef image = CGBitmapContextCreateImage(bitmap);
    CGImageDestinationRef out = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data, type, 1, NULL);
    NSDictionary *options = @{(id)kCGImagePropertyOrientation: @(orientation)};
    CGImageDestinationAddImage(out, image, (__bridge CFDictionaryRef)options);
    assert(CGImageDestinationFinalize(out));
    CFRelease(out);
    CGImageRelease(image);
    CGContextRelease(bitmap);
    CGColorSpaceRelease(rgb);
    return [data base64EncodedStringWithOptions:0];
}

// Stand in for the WK message, its frame and the receiving workspace window.
@interface Fixture : NSObject
@property BOOL isMainFrame, isKeyWindow, isLoading;
@property NSInteger port;
@property NSURL *URL;
@property NSDictionary *body;
@end
@implementation Fixture
- (id)window { return self; }
- (id)webView { return self; }
- (id)frameInfo { return self; }
- (id)securityOrigin { return self; }
- (id)attachedSheet { return nil; }
- (NSString *)protocol { return @"http"; }
- (NSString *)host { return @"127.0.0.1"; }
@end

@interface PrintDouble : NSObject
@property NSString *jobTitle;
@property NSPrintPanelOptions options;
@property BOOL showsPrintPanel, showsProgressPanel, canSpawnSeparateThread;
@property (weak) id delegate;
@property (weak) NSWindow *window;
@end
@implementation PrintDouble
- (id)printPanel { return self; }
- (void)runOperationModalForWindow:(NSWindow *)window delegate:(id)delegate
                   didRunSelector:(SEL)selector contextInfo:(void *)context {
    assert(NSThread.isMainThread && !self.delegate);
    assert(self.showsPrintPanel && self.showsProgressPanel && !self.canSpawnSeparateThread);
    assert(self.options & NSPrintPanelShowsCopies);
    assert(self.options & NSPrintPanelShowsPageRange);
    assert(self.options & NSPrintPanelShowsPreview);
    assert(!context && selector == @selector(printOperationDidRun:success:contextInfo:));
    self.window = window;
    self.delegate = delegate;
}
- (void)complete:(BOOL)success {
    [self.delegate printOperationDidRun:(id)self success:success contextInfo:NULL];
}
@end

@interface TestBridge : WSPrintBridge
@property NSUInteger sheets, pages;
@end
@implementation TestBridge
- (NSPrintOperation *)operationForDocument:(PDFDocument *)pdf {
    self.sheets++;
    self.pages = pdf.pageCount;
    return (id)[PrintDouble new];
}
@end

static bool authorize(uint16_t port, const char *member) {
    assert(!NSThread.isMainThread);
    return port == 43210 && !strcmp(member, "member");
}

static void settle(TestBridge *bridge) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3];
    while (bridge.pending && !bridge.operation && deadline.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    assert(!bridge.pending || bridge.operation);
}

int main(void) {
    @autoreleasepool {
        NSString *pdf = samplePDF(nil);
        NSString *png = sampleImage(CFSTR("public.png"), 1);
        NSString *jpeg = sampleImage(CFSTR("public.jpeg"), 6);
        assert(printDocument(pdf).pageCount == 2);
        assert(!printDocument(samplePDF(@{(id)kCGPDFContextOwnerPassword: @"owner",
                                          (id)kCGPDFContextUserPassword: @"user"})));
        assert(!printDocument(samplePDF(@{(id)kCGPDFContextOwnerPassword: @"owner",
                                          (id)kCGPDFContextAllowsPrinting: @NO})));
        PDFDocument *landscape = printDocument(png), *portrait = printDocument(jpeg);
        assert(landscape.pageCount == 1 && portrait.pageCount == 1);
        NSRect a = [[landscape pageAtIndex:0] boundsForBox:kPDFDisplayBoxMediaBox];
        NSRect b = [[portrait pageAtIndex:0] boundsForBox:kPDFDisplayBoxMediaBox];
        assert(a.size.width == 80 && a.size.height == 40);
        assert(b.size.width == 40 && b.size.height == 80);
        assert(!printableSize(0, 1) && !printableSize(16385, 1) && !printableSize(1, SIZE_MAX));
        assert(printableSize(8000, 8000) && !printableSize(8000, 8001));
        assert(!validTitle(@"../path") && !validTitle(@"\n") && !validTitle(@"a\u202eb"));
        assert(!printDocument(@"") && !printDocument(@"!!!!"));
        assert(!printDocument(sampleImage(CFSTR("public.tiff"), 1)));
        assert(!printDocument([pdf substringToIndex:pdf.length / 2]));
        assert(!printDocument([png substringToIndex:png.length - 8]));
        assert(!printDocument([jpeg substringToIndex:jpeg.length - 8]));

        Fixture *sender = [Fixture new];
        sender.port = 43210;
        sender.URL = [NSURL URLWithString:@"http://127.0.0.1:43210/"];
        sender.isKeyWindow = YES;
        TestBridge *bridge = [TestBridge new];
        bridge.host = (id)sender;
        bridge.port = 43210;
        bridge.authorize = authorize;
        __block int errors = 0, approved = 0, cancelled = 0;
        void (^request)(NSString *, NSString *) = ^(NSString *data, NSString *member) {
            sender.body = @{@"base64":data, @"name":@"서울 캠페인", @"memberId":member};
            [bridge userContentController:(id)sender didReceiveScriptMessage:(id)sender replyHandler:^(id result, NSString *error) {
                assert(NSThread.isMainThread && (!!error != !!result));
                if (error) errors++;
                else if ([result boolValue]) approved++;
                else cancelled++;
            }];
        };
        request(pdf, @"member");
        sender.isMainFrame = YES;
        sender.port++;
        request(pdf, @"member");
        sender.port--;
        sender.isKeyWindow = NO;
        request(pdf, @"member");
        sender.isKeyWindow = YES;
        assert(errors == 3);
        request(pdf, @"other");
        settle(bridge);
        request(@"bad data", @"member");
        settle(bridge);
        request(pdf, @"member");
        bridge.generation++;
        settle(bridge);
        assert(errors == 6 && !bridge.sheets);
        request(pdf, @"member");
        request(png, @"member");
        settle(bridge);
        PrintDouble *first = (id)bridge.operation;
        assert(first.window == (id)sender && [first.jobTitle isEqual:@"서울 캠페인"]);
        assert(errors == 7 && bridge.sheets == 1 && bridge.pages == 2);
        request(jpeg, @"member");
        [first complete:NO];
        assert(errors == 8 && cancelled == 1 && !bridge.pending);
        request(jpeg, @"member");
        settle(bridge);
        [first complete:YES];
        assert(!approved && bridge.pages == 1 && bridge.sheets == 2);
        [(PrintDouble *)(id)bridge.operation complete:YES];
        assert(approved == 1 && !bridge.pending && !bridge.operation);
    }
    return 0;
}
