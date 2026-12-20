#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <PDFKit/PDFKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

typedef bool (*WSPrintAuthorization)(uint16_t port, const char *member);
typedef void (^WSPrintReply)(id result, NSString *error);
static const NSUInteger maxPrintBytes = 100 * 1024 * 1024;

static BOOL validTitle(id name) {
    if (![name isKindOfClass:NSString.class] || [name length] > 255 ||
        [name lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 255 ||
        ![name stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length)
        return NO;
    return [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound &&
        [name rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/\\"]].location == NSNotFound;
}

static BOOL printableSize(size_t width, size_t height) {
    return width && height && width <= 16384 && height <= 16384 && width * height <= 64000000;
}

// Check dimensions before decoding. Apply EXIF orientation to the full image,
// never the low-resolution thumbnail a camera may have embedded in the file.
static PDFDocument *imageDocument(NSData *data, NSString *type) {
    NSDictionary *options = @{(id)kCGImageSourceShouldCache: @NO};
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, (__bridge CFDictionaryRef)options);
    if (!source) return nil;
    CGImageRef image = NULL;
    if ([(__bridge NSString *)CGImageSourceGetType(source) isEqual:type] &&
        CGImageSourceGetCount(source) == 1 && CGImageSourceGetStatus(source) == kCGImageStatusComplete) {
        NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
        size_t width = [info[(id)kCGImagePropertyPixelWidth] unsignedIntegerValue];
        size_t height = [info[(id)kCGImagePropertyPixelHeight] unsignedIntegerValue];
        if (printableSize(width, height)) {
            NSDictionary *decode = @{
                (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
                (id)kCGImageSourceThumbnailMaxPixelSize: @(MAX(width, height))
            };
            image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)decode);
        }
    }
    BOOL complete = image && CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete;
    CFRelease(source);
    if (!image) return nil;
    size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
    NSImage *input = complete && printableSize(width, height) ?
        [[NSImage alloc] initWithCGImage:image size:NSMakeSize(width, height)] : nil;
    CGImageRelease(image);
    PDFPage *page = input ? [[PDFPage alloc] initWithImage:input] : nil;
    if (!page) return nil;
    PDFDocument *pdf = [PDFDocument new];
    [pdf insertPage:page atIndex:0];
    return pdf;
}

static PDFDocument *printDocument(NSString *base64) {
    if (!base64.length || base64.length % 4 || base64.length > ((maxPrintBytes + 2) / 3) * 4)
        return nil;
    NSData *data = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
    NSUInteger end = data.length;
    const uint8_t *bytes = data.bytes;
    if (end < 10 || end > maxPrintBytes) return nil;
    if (!memcmp(bytes, "\x89PNG\r\n\x1a\n", 8) && !memcmp(bytes + end - 8, "IEND\xae\x42\x60\x82", 8))
        return imageDocument(data, @"public.png");
    if (!memcmp(bytes, "\xff\xd8\xff", 3) && !memcmp(bytes + end - 2, "\xff\xd9", 2))
        return imageDocument(data, @"public.jpeg");
    if (memcmp(bytes, "%PDF-", 5)) return nil;
    while (end && strchr(" \t\r\n\f", bytes[end - 1])) end--;
    if (end < 10 || memcmp(bytes + end - 5, "%%EOF", 5)) return nil;
    PDFDocument *pdf = [[PDFDocument alloc] initWithData:data];
    if (!pdf || pdf.isLocked || !pdf.allowsPrinting || !pdf.pageCount || ![pdf pageAtIndex:0])
        return nil;
    return pdf;
}

@interface WSPrintBridge : NSObject <WKScriptMessageHandlerWithReply>
@property (weak) WKWebView *host;
@property uint16_t port;
@property WSPrintAuthorization authorize;
@property NSUInteger generation;
@property (copy) WSPrintReply pending;
@property NSPrintOperation *operation;
@end

@implementation WSPrintBridge
- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object change:(NSDictionary *)change context:(void *)ctx {
    if (object == self.host && self.host.loading) self.generation++;
}

- (BOOL)activeWindow {
    WKWebView *view = self.host;
    NSURL *url = view.URL;
    return view && !view.loading && view.window.isKeyWindow && !view.window.attachedSheet &&
        [url.scheme isEqual:@"http"] && [url.host isEqual:@"127.0.0.1"] && url.port.integerValue == self.port;
}

- (void)finish:(NSNumber *)result error:(NSString *)error {
    WSPrintReply reply = self.pending;
    self.pending = nil;
    self.operation = nil;
    if (reply) reply(result, error);
}

- (void)printOperationDidRun:(NSPrintOperation *)operation success:(BOOL)success contextInfo:(void *)context {
    if (self.operation == operation) [self finish:@(success) error:nil];
}

- (NSPrintOperation *)operationForDocument:(PDFDocument *)pdf {
    NSPrintInfo *info = [NSPrintInfo.sharedPrintInfo copy];
    info.jobDisposition = NSPrintSpoolJob;
    return [pdf printOperationForPrintInfo:info scalingMode:kPDFPrintPageScaleDownToFit autoRotate:YES];
}

- (void)present:(PDFDocument *)pdf name:(NSString *)name {
    @try {
        NSPrintOperation *operation = [self operationForDocument:pdf];
        if (!operation) {
            [self finish:nil error:@"Could not prepare this PDF for printing."];
            return;
        }
        self.operation = operation;
        operation.jobTitle = name;
        operation.showsPrintPanel = YES;
        operation.showsProgressPanel = YES;
        operation.canSpawnSeparateThread = NO;
        operation.printPanel.options |= NSPrintPanelShowsCopies | NSPrintPanelShowsPageRange |
            NSPrintPanelShowsPaperSize | NSPrintPanelShowsOrientation | NSPrintPanelShowsPreview;
        [operation runOperationModalForWindow:self.host.window delegate:self
            didRunSelector:@selector(printOperationDidRun:success:contextInfo:) contextInfo:NULL];
    } @catch (NSException *exception) {
        [self finish:nil error:@"Could not open the print dialog."];
    }
}

- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(WSPrintReply)reply {
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    if (message.webView != self.host || !message.frameInfo.isMainFrame ||
        ![origin.protocol isEqual:@"http"] || ![origin.host isEqual:@"127.0.0.1"] ||
        origin.port != self.port || ![self activeWindow]) {
        reply(nil, @"Print from the current workspace.");
        return;
    }
    if (self.pending) {
        reply(nil, @"A print request is already in progress.");
        return;
    }
    NSDictionary *body = [message.body isKindOfClass:NSDictionary.class] ? message.body : nil;
    NSString *base64 = body[@"base64"], *name = body[@"name"], *member = body[@"memberId"];
    if (![base64 isKindOfClass:NSString.class] || !validTitle(name) ||
        ![member isKindOfClass:NSString.class] || !member.length || member.length > 255 ||
        [member rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) {
        reply(nil, @"Invalid print request.");
        return;
    }
    self.pending = reply;
    NSUInteger generation = self.generation;
    uint16_t port = self.port;
    WSPrintAuthorization authorize = self.authorize;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        @autoreleasepool {
            PDFDocument *pdf = nil;
            @try {
                pdf = printDocument(base64);
            } @catch (NSException *exception) {
                pdf = nil;
            }
            BOOL allowed = pdf && member.UTF8String && authorize(port, member.UTF8String);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!pdf) [self finish:nil error:@"Choose a printable PDF, PNG, or JPEG up to 100 MB. Images must be at most 64 megapixels and 16,384 pixels per side."];
                else if (!allowed || generation != self.generation || ![self activeWindow])
                    [self finish:nil error:@"Print from the current signed-in workspace."];
                else [self present:pdf name:name];
            });
        }
    });
}
@end

static char printAssociation;
void ws_configure_printing(WKWebView *host, uint16_t port, WSPrintAuthorization authorize) {
    WSPrintBridge *bridge = objc_getAssociatedObject(host, &printAssociation);
    if (!bridge) {
        bridge = [WSPrintBridge new];
        bridge.host = host;
        [host.configuration.userContentController addScriptMessageHandlerWithReply:bridge
            contentWorld:WKContentWorld.pageWorld name:@"workSystemPrintPdf"];
        [host addObserver:bridge forKeyPath:@"loading" options:0 context:NULL];
        objc_setAssociatedObject(host, &printAssociation, bridge, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    bridge.generation++;
    bridge.port = port;
    bridge.authorize = authorize;
}
