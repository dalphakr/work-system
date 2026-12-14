#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// Wry keeps ownership of the workspace navigation delegate. Each permitted
// page has its own network iframe, cookie store, navigation delegate and crop.
@interface WSFrameCrop : NSView
@property (copy) NSArray<NSBezierPath *> *clips;
@end
@implementation WSFrameCrop
- (BOOL)isFlipped { return YES; }
- (NSView *)hitTest:(NSPoint)point {
    NSPoint local = [self convertPoint:point fromView:self.superview];
    for (NSBezierPath *clip in self.clips)
        if (![clip containsPoint:local]) return nil;
    return [super hitTest:point];
}
@end

static BOOL vector(id value, NSUInteger count) {
    if (![value isKindOfClass:NSArray.class] || [value count] != count) return NO;
    for (id n in value)
        if (![n isKindOfClass:NSNumber.class] || !isfinite([n doubleValue])) return NO;
    return YES;
}
static NSRect rectFrom(NSArray *v) {
    return NSMakeRect([v[0] doubleValue], [v[1] doubleValue], [v[2] doubleValue], [v[3] doubleValue]);
}
static NSRect scaled(NSRect r, NSPoint origin, CGFloat s) {
    return NSMakeRect((r.origin.x-origin.x)*s, (r.origin.y-origin.y)*s, r.size.width*s, r.size.height*s);
}
// A fragment belongs to the document. The HTTP response URL omits it.
static BOOL sameResource(NSURL *candidate, NSURL *declared) {
    if ([candidate isEqual:declared]) return YES;
    if (!declared.fragment || candidate.fragment) return NO;
    NSURLComponents *components = [NSURLComponents componentsWithURL:declared resolvingAgainstBaseURL:NO];
    components.fragment = nil;
    return [candidate isEqual:components.URL];
}
static NSString *attr(NSString *s) {
    return [[[s stringByReplacingOccurrencesOfString:@"&" withString:@"&amp;"]
             stringByReplacingOccurrencesOfString:@"\"" withString:@"&quot;"]
             stringByReplacingOccurrencesOfString:@"<" withString:@"&lt;"];
}

@interface WSFramePage : NSObject <WKNavigationDelegate, WKUIDelegate>
@property (weak) WKWebView *host;
@property (copy) NSString *documentId;
@property (copy) NSString *instanceId;
@property NSURL *url;
@property WKWebView *view;
@property WSFrameCrop *crop;
@property BOOL wrapperStarted, pageStarted;
@end

@implementation WSFramePage
- (void)hide {
    NSResponder *responder = self.host.window.firstResponder;
    if (self.crop && [responder isKindOfClass:NSView.class] && [(NSView *)responder isDescendantOf:self.crop])
        [self.host.window makeFirstResponder:self.host];
    [self.crop removeFromSuperview];
    self.view.navigationDelegate = nil;
    [self.view stopLoading];
    self.view.UIDelegate = nil;
    self.crop = nil;
    self.view = nil;
}
- (void)create {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.userContentController = [WKUserContentController new];
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    self.view = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    self.view.allowsLinkPreview = NO;
    self.view.navigationDelegate = self;
    self.view.UIDelegate = self;
    self.view.accessibilityLabel = self.url.host;
    self.crop = [WSFrameCrop new];
    self.crop.wantsLayer = YES;
    self.crop.layer.masksToBounds = YES;
    [self.crop addSubview:self.view];
    [self.host.superview addSubview:self.crop positioned:NSWindowAbove relativeTo:self.host];
    self.wrapperStarted = NO;
    self.pageStarted = NO;
    NSURLComponents *origin = [NSURLComponents componentsWithURL:self.url resolvingAgainstBaseURL:NO];
    origin.path = @""; origin.query = nil; origin.fragment = nil;
    NSString *html = [NSString stringWithFormat:
        @"<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';"
         " base-uri 'none'; object-src 'none'; form-action 'none'; frame-src %@; style-src 'unsafe-inline'\">"
         "<style>*{margin:0;border:0}iframe{display:block;width:100vw;height:100vh}</style>"
         "<iframe title=\"Embedded page\" sandbox=\"allow-scripts\" referrerpolicy=\"no-referrer\""
         " allow=\"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'\""
         " src=\"%@\"></iframe>", attr(origin.string), attr(self.url.absoluteString)];
    [self.view loadHTMLString:html baseURL:nil];
}
- (void)place:(NSDictionary *)layout {
    NSArray *r = layout[@"full"], *s = layout[@"clip"], *rounded = layout[@"rounded"];
    NSNumber *width = layout[@"viewportWidth"];
    if (!self.host.window || !self.host.superview || !vector(r,4) || !vector(s,4) ||
        ![rounded isKindOfClass:NSArray.class] || ![width isKindOfClass:NSNumber.class] ||
        !isfinite(width.doubleValue) || width.doubleValue <= 0) { [self hide]; return; }
    NSRect full = rectFrom(r), clip = rectFrom(s);
    CGFloat scale = NSWidth(self.host.bounds) / width.doubleValue;
    NSRect viewport = NSMakeRect(0,0,width.doubleValue,NSHeight(self.host.bounds)/scale);
    if (NSIsEmptyRect(clip) || !NSContainsRect(full,clip) ||
        !NSContainsRect(NSInsetRect(viewport,-0.01,-0.01),clip)) { [self hide]; return; }
    NSMutableArray *paths = [NSMutableArray array];
    for (NSArray *item in rounded) {
        if (!vector(item,5) || [item[4] doubleValue] < 0) { [self hide]; return; }
        NSRect rect = scaled(rectFrom(item),clip.origin,scale);
        CGFloat radius = [item[4] doubleValue]*scale;
        [paths addObject:[NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius]];
    }
    if (!self.view) [self create];
    NSRect screenClip = scaled(clip, NSZeroPoint, scale);
    if (!self.host.isFlipped) screenClip.origin.y = NSHeight(self.host.bounds)-NSMaxY(screenClip);
    self.crop.frame = [self.host convertRect:screenClip toView:self.host.superview];
    self.view.frame = scaled(full,clip.origin,scale);
    self.crop.clips = paths;
    self.crop.layer.mask = nil;
    CALayer *layer = self.crop.layer;
    for (NSBezierPath *path in paths) {
        CAShapeLayer *mask = [CAShapeLayer layer];
        mask.frame = self.crop.bounds;
        if (@available(macOS 14.0,*)) mask.path = path.CGPath;
        layer.mask = mask;
        layer = mask;
    }
}
- (void)webView:(WKWebView *)v decidePolicyForNavigationAction:(WKNavigationAction *)a
 decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    BOOL wrapper = !self.wrapperStarted && a.targetFrame.mainFrame && [a.request.URL.absoluteString isEqual:@"about:blank"];
    BOOL child = !self.pageStarted && a.targetFrame && !a.targetFrame.mainFrame && a.sourceFrame.mainFrame &&
        [a.request.HTTPMethod isEqual:@"GET"] && sameResource(a.request.URL,self.url);
    BOOL allow = v == self.view && !a.shouldPerformDownload && (wrapper || child);
    if (allow && wrapper) self.wrapperStarted = YES;
    if (allow && child) self.pageStarted = YES;
    reply(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)v decidePolicyForNavigationResponse:(WKNavigationResponse *)r
 decisionHandler:(void (^)(WKNavigationResponsePolicy))reply {
    BOOL wrapper = self.wrapperStarted && r.forMainFrame && [r.response.URL.absoluteString isEqual:@"about:blank"];
    NSHTTPURLResponse *http = [r.response isKindOfClass:NSHTTPURLResponse.class] ? (NSHTTPURLResponse *)r.response : nil;
    BOOL page = self.pageStarted && !r.forMainFrame && sameResource(r.response.URL,self.url) && r.canShowMIMEType &&
        [r.response.MIMEType isEqual:@"text/html"] && http.statusCode >= 200 && http.statusCode < 300;
    if (v != self.view || !page || !self.host) {
        reply(v == self.view && wrapper ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
        return;
    }
    // Navigation and rendering are asynchronous. Verify the exact live leaf again
    // before letting its response commit, even when another leaf has the same URL.
    NSString *check = @"return window.workSystemFramePages?.isPresent(documentId, instanceId) === true";
    [self.host callAsyncJavaScript:check arguments:@{@"documentId":self.documentId,@"instanceId":self.instanceId}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
            BOOL current = !error && v == self.view && [result isEqual:@YES];
            reply(current ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
        }];

}
- (void)webView:(WKWebView *)v didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)c
 completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    BOOL trust = [c.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust];
    reply(trust ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}
- (WKWebView *)webView:(WKWebView *)v createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
 forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features { return nil; }
- (void)webView:(WKWebView *)v runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
 initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))reply { reply(nil); }
- (void)webView:(WKWebView *)v requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
 initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type decisionHandler:(void (^)(WKPermissionDecision))reply {
    reply(WKPermissionDecisionDeny);
}
@end

@interface WSFramePages : NSObject <WKScriptMessageHandler>
@property (weak) WKWebView *host;
@property NSString *nonce;
@property uint16_t port;
@property NSMutableDictionary<NSString *, WSFramePage *> *pages;
@end

@implementation WSFramePages
- (void)clear {
    for (WSFramePage *page in self.pages.allValues) [page hide];
    [self.pages removeAllObjects];
}
- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object change:(NSDictionary *)change context:(void *)ctx {
    if (object == self.host && self.host.loading) [self clear];
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    if (message.webView != self.host || !message.frameInfo.isMainFrame ||
        ![origin.protocol isEqual:@"http"] || ![origin.host isEqual:@"127.0.0.1"] || origin.port != self.port ||
        ![self.host.URL.host isEqual:origin.host] || self.host.URL.port.integerValue != self.port ||
        ![message.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *d = message.body;
    NSString *instance = d[@"instanceId"], *document = d[@"documentId"];
    if (![d[@"nonce"] isEqual:self.nonce] || ![instance isKindOfClass:NSString.class] ||
        ![document isKindOfClass:NSString.class] || ![[NSUUID alloc] initWithUUIDString:instance] ||
        ![[NSUUID alloc] initWithUUIDString:document]) return;
    WSFramePage *p = self.pages[instance];
    if ([d[@"action"] isEqual:@"prepare"]) {
        if (p || ![d[@"url"] isKindOfClass:NSString.class]) return;
        NSURL *url = [NSURL URLWithString:d[@"url"]];
        // The origin also becomes one CSP source expression in the wrapper.
        NSCharacterSet *hostChars = [NSCharacterSet characterSetWithCharactersInString:
            @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-:[]"];
        if (![url.scheme isEqual:@"https"] || !url.host.length || url.user || url.password ||
            [url.host rangeOfCharacterFromSet:hostChars.invertedSet].location != NSNotFound) return;
        p = [WSFramePage new]; p.host = self.host; p.url = url; p.documentId = document; p.instanceId = instance;
        self.pages[instance] = p;
        return;
    }
    if (!p || ![p.documentId isEqual:document]) return;
    if ([d[@"action"] isEqual:@"place"] && [d[@"layout"] isKindOfClass:NSDictionary.class])
        [p place:d[@"layout"]];
    else {
        [p hide];
        if ([d[@"action"] isEqual:@"release"]) [self.pages removeObjectForKey:instance];
    }
}
@end

static char association;
void ws_configure_frame_pages(WKWebView *host, uint16_t port, const uint8_t *bytes, size_t length) {
    WSFramePages *manager = objc_getAssociatedObject(host,&association);
    if (!manager) {
        manager = [WSFramePages new]; manager.host = host; manager.nonce = NSUUID.UUID.UUIDString;
        manager.pages = [NSMutableDictionary dictionary];
        NSString *source = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        source = [source stringByReplacingOccurrencesOfString:@"/* native nonce */"
            withString:[NSString stringWithFormat:@"\"%@\"",manager.nonce]];
        WKUserContentController *controller = host.configuration.userContentController;
        [controller addScriptMessageHandler:manager name:@"workSystemFramePage"];
        [controller addUserScript:[[WKUserScript alloc] initWithSource:source
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
        [host addObserver:manager forKeyPath:@"loading" options:0 context:NULL];
        objc_setAssociatedObject(host,&association,manager,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    [manager clear]; manager.port = port;
}
