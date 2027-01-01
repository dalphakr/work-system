#import "meeting_audio.h"
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <Speech/Speech.h>
#import <objc/runtime.h>

typedef void (^WSReply)(id, NSString *);
typedef bool (*WSRecordingOwner)(uint16_t, const char *, const char *, uint8_t *);

@interface WSRecordingVault : NSObject
+ (void)startAt:(NSURL *)directory;
+ (NSDictionary *)perform:(NSDictionary *)input owner:(NSData *)owner;
@end

void ws_start_transcription_vault(const uint8_t *bytes, size_t length) {
    NSString *path = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    if (path.isAbsolutePath) [WSRecordingVault startAt:[NSURL fileURLWithPath:path isDirectory:YES]];
}

@interface WSLocalSpeech : NSObject
+ (void)prepare:(NSString *)language reply:(void (^)(BOOL))reply;
+ (void)recognize:(NSString *)language pcm:(NSString *)pcm final:(BOOL)final reply:(void (^)(NSArray *))reply;
@end

static NSString *const closed = @"The workspace recording has closed.";
static NSString *const denied = @"Allow microphone access in System Settings.";
static BOOL validKey(id value) {
    return [value isKindOfClass:NSString.class] && [value length] > 0 && [value length] <= 255 &&
        [value rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound;
}

// Serial ownership of the HAL objects. One pending WK reply at a time provides
// backpressure, including when WebKit crashes without sending pagehide.
@interface WSMeetingStream : NSObject
@property (atomic) BOOL cancelled;
@property (nonatomic) WSMeetingSource *source;
@property (nonatomic) WSMeetingAudio *audio;
@property (nonatomic) dispatch_source_t timer;
@property (nonatomic, copy) WSReply reader;
@property (nonatomic) NSArray *tail;
@property (nonatomic) uint64_t offset;
@property (nonatomic) NSTimeInterval lastRead;
@end

@implementation WSMeetingStream
- (NSArray *)drain:(NSString *)reason {
    if (!_audio) {
        NSArray *tail = _tail;
        _tail = nil;
        return tail ?: @[];
    }
    dispatch_source_cancel(_timer);
    _timer = nil;
    NSString *error = nil;
    NSMutableArray *tail = [[_audio read:YES error:&error] mutableCopy];
    _offset = _audio.sampleCount;
    _audio = nil;
    if (reason || error)
        [tail addObject:@{@"type":@"interrupted", @"message":reason ?: error}];
    return tail;
}

- (void)answer:(NSArray *)events {
    WSReply reply = _reader;
    _reader = nil;
    if (reply) reply(events, nil);
    else _tail = events;
}

- (void)interrupt:(NSString *)reason {
    if (_audio) [self answer:[self drain:reason]];
}

- (void)tick {
    if (!_audio) return;
    if (!_reader) {
        if (NSProcessInfo.processInfo.systemUptime - _lastRead > 2)
            [self interrupt:@"The workspace stopped receiving audio. Resume when it is ready."];
        return;
    }
    _lastRead = NSProcessInfo.processInfo.systemUptime;
    NSString *error = nil;
    NSArray *events = [_audio read:NO error:&error];
    if (error) events = [events arrayByAddingObjectsFromArray:[self drain:error]];
    if (events.count) [self answer:events];
}

- (NSString *)startOnQueue:(dispatch_queue_t)queue {
    if (self.cancelled || _audio || _tail) return closed;
    WSMeetingAudio *audio = [[WSMeetingAudio alloc] initWithSource:_source offset:_offset];
    NSString *error = [audio start];
    if (error || self.cancelled) {
        [audio close];
        return error ?: closed;
    }
    _audio = audio;
    _lastRead = NSProcessInfo.processInfo.systemUptime;
    _timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
    dispatch_source_set_timer(_timer, dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC),
                              50 * NSEC_PER_MSEC, 5 * NSEC_PER_MSEC);
    __weak WSMeetingStream *weak = self;
    dispatch_source_set_event_handler(_timer, ^{ @autoreleasepool { [weak tick]; } });
    dispatch_resume(_timer);
    return nil;
}

- (void)read:(WSReply)reply {
    if (_reader) reply(nil, closed);
    else if (!_audio) reply([self drain:nil], nil);
    else _reader = reply;
}

- (void)finish:(WSReply)reply {
    NSArray *events = [self drain:nil];
    if (_reader) [self answer:@[]];
    if (reply) reply(events, nil);
}
@end

// Keep only the settings destination after a failed start. A new session
// always resolves its own sources from the foreground workspace.
typedef NS_ENUM(NSUInteger, WSRecordingSettings) {
    WSMicrophoneSettings, WSCallSettings, WSSystemOnlySettings
};

@interface WSTranscription : NSObject <WKScriptMessageHandlerWithReply>
@property (weak) WKWebView *host;
@property uint16_t port;
@property NSString *nonce;
@property WSRecordingOwner owner;
@property dispatch_queue_t storage;
@property dispatch_queue_t queue;
@property NSUInteger generation;
@property NSString *recording;
@property NSString *member;
@property NSString *workspaceId;
@property WSMeetingStream *stream;
@property (copy) WSReply pending;
@property WSRecordingSettings recordingSettings;
@end

@implementation WSTranscription
- (instancetype)init {
    if ((self = [super init])) {
        _nonce = NSUUID.UUID.UUIDString;
        _storage = dispatch_queue_create("app.work-system.meeting-storage", DISPATCH_QUEUE_SERIAL);
        _queue = dispatch_queue_create("app.work-system.meeting", DISPATCH_QUEUE_SERIAL);
    }
    return self;
}

- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
    WSMeetingStream *stream = _stream;
    stream.cancelled = YES;
    if (stream) dispatch_async(_queue, ^{ [stream finish:nil]; });
}

- (void)clear {
    _generation++;
    WSMeetingStream *stream = _stream;
    stream.cancelled = YES;
    if (stream) dispatch_async(_queue, ^{ [stream finish:nil]; });
    _recording = nil;
    _member = _workspaceId = nil;
    _stream = nil;
    WSReply pending = _pending;
    _pending = nil;
    if (pending) pending(nil, closed);
}

- (void)windowClosed:(NSNotification *)notification {
    if (notification.object == self.host.window) [self clear];
}

- (void)sleeping:(NSNotification *)notification {
    (void)notification;
    WSMeetingStream *stream = _stream;
    if (_pending) [self clear];
    else if (stream) dispatch_async(_queue, ^{ [stream interrupt:@"Recording paused when this Mac went to sleep."]; });
}

- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object change:(NSDictionary *)change context:(void *)ctx {
    if (object == self.host && self.host.loading) [self clear];
}

- (BOOL)workspace {
    WKWebView *host = self.host;
    NSURL *url = host.URL;
    return host.window && !host.loading && [url.scheme isEqual:@"http"] &&
        [url.host isEqual:@"127.0.0.1"] && url.port.integerValue == _port &&
        ![url.path isEqual:@"/__desktop/plugin-proxy.html"] && ![url.path isEqual:@"/plugin-embed.html"];
}

- (BOOL)foreground {
    return [self workspace] && self.host.window.isKeyWindow && !self.host.window.attachedSheet;
}

- (void)complete:(NSString *)error resume:(BOOL)resume {
    WSReply reply = _pending;
    _pending = nil;
    if (error && !resume) [self clear];
    if (reply) reply(nil, error);
}

- (void)activate:(WSMeetingStream *)stream resume:(BOOL)resume {
    if (_stream != stream || !_pending) return;
    if (![self workspace]) { [self clear]; return; }
    // A microphone prompt can outlive the foreground action on this Mac.
    if (stream.source.systemAudio && ![self foreground]) {
        [self complete:closed resume:resume];
        return;
    }
    dispatch_queue_t queue = _queue;
    dispatch_async(queue, ^{
        NSString *error = [stream startOnQueue:queue];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.stream == stream) [self complete:error resume:resume];
        });
    });
}

- (void)begin:(NSDictionary *)options resume:(BOOL)resume reply:(WSReply)reply {
    if (![self foreground] || _pending) { reply(nil, @"Start recording in the open Mac workspace."); return; }
    _pending = reply;
    WSMeetingStream *stream = _stream;
    WSRecordingOwner owner = _owner;
    NSString *workspace = _workspaceId;
    uint16_t port = _port;
    NSString *member = _member;
    dispatch_async(_queue, ^{
        NSString *error = nil;
        uint8_t scope[32];
        if (!owner || !owner(port, workspace.UTF8String, member.UTF8String, scope))
            error = @"Sign in to the current workspace before recording.";
        if (!error && !resume) stream.source = [WSMeetingSource resolve:options error:&error];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.stream != stream || !self.pending) return;
            if (error || ![self foreground]) {
                [self complete:error ?: closed resume:resume];
                return;
            }
            if (stream.source.microphoneOff) {
                self.recordingSettings = WSSystemOnlySettings;
                [self activate:stream resume:resume];
                return;
            }
            self.recordingSettings = stream.source.hasTap ? WSCallSettings : WSMicrophoneSettings;
            AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            if (status == AVAuthorizationStatusNotDetermined) {
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (self.stream != stream) return;
                        if (granted) [self activate:stream resume:resume];
                        else [self complete:denied resume:resume];
                    });
                }];
            } else if (status == AVAuthorizationStatusAuthorized) [self activate:stream resume:resume];
            else [self complete:denied resume:resume];
        });
    });
}

- (void)vault:(NSDictionary *)options workspace:(NSString *)workspace member:(NSString *)member reply:(WSReply)reply {
    if (![options[@"workspaceId"] isEqual:workspace] || ![options[@"memberId"] isEqual:member]) {
        reply(nil, closed);
        return;
    }
    WSRecordingOwner owner = _owner;
    uint16_t port = _port;
    // Disk IO and key operations must never delay the real-time capture queue.
    dispatch_async(_storage, ^{
        @autoreleasepool {
            uint8_t scope[32], current[32];
            if (!owner || !owner(port, workspace.UTF8String, member.UTF8String, scope)) {
                reply(nil, @"The current workspace session is unavailable.");
                return;
            }
            NSData *identity = [NSData dataWithBytes:scope length:sizeof(scope)];
            NSDictionary *result = [WSRecordingVault perform:options owner:identity];
            if (!result) {
                reply(nil, @"Could not access this recording on this Mac.");
                return;
            }
            // An account or gateway can change while a large read is in flight.
            if (result.count && (!owner(port, workspace.UTF8String, member.UTF8String, current) ||
                                 memcmp(scope, current, sizeof(scope)))) {
                reply(nil, closed);
                return;
            }
            reply(result, nil);
        }
    });
}

- (void)speech:(NSString *)action options:(NSDictionary *)options reply:(WSReply)reply {
    NSString *language = options[@"language"];
    if (!validKey(language)) { reply(nil, @"Choose a transcription language."); return; }
    if ([action isEqual:@"prepareSpeech"]) {
        if (@available(macOS 26, *)) {
            // Asset discovery never requests microphone or speech permission.
        } else if (SFSpeechRecognizer.authorizationStatus != SFSpeechRecognizerAuthorizationStatusAuthorized &&
                   (![options[@"userAction"] isEqual:@YES] || ![self foreground])) {
            reply(@NO, nil);
            return;
        }
        [WSLocalSpeech prepare:language reply:^(BOOL available) { reply(@(available), nil); }];
        return;
    }
    NSString *pcm = options[@"pcm"];
    if (![pcm isKindOfClass:NSString.class] || pcm.length > 1066668 ||
        ![options[@"final"] isKindOfClass:NSNumber.class]) {
        reply(nil, @"Use a mono PCM clip up to 25 seconds.");
        return;
    }
    [WSLocalSpeech recognize:language pcm:pcm final:[options[@"final"] boolValue] reply:^(NSArray *spans) {
        reply(spans, spans ? nil : @"On-device speech recognition is unavailable for this clip.");
    }];
}

- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(WSReply)reply {
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    NSDictionary *body = [message.body isKindOfClass:NSDictionary.class] ? message.body : nil;
    NSString *action = body[@"action"], *key = body[@"id"], *member = body[@"memberId"];
    NSString *workspace = body[@"workspaceId"];
    NSDictionary *options = [body[@"options"] isKindOfClass:NSDictionary.class] ? body[@"options"] : nil;
    if (!message.webView || message.webView != self.host || !message.frameInfo.isMainFrame ||
        ![origin.protocol isEqual:@"http"] || ![origin.host isEqual:@"127.0.0.1"] ||
        origin.port != _port || ![self workspace] || ![body[@"nonce"] isEqual:_nonce] ||
        !validKey(workspace) || !validKey(member) || !validKey(action)) {
        reply(nil, @"Use the current signed-in workspace.");
        return;
    }
    NSUInteger generation = _generation;
    __weak WSTranscription *weak = self;
    WSReply deliver = ^(id result, NSString *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            WSTranscription *bridge = weak;
            if (bridge.generation == generation && [bridge workspace]) reply(result, error);
            else reply(nil, closed);
        });
    };
    if ([action isEqual:@"vault"]) {
        [self vault:options workspace:workspace member:member reply:deliver];
    } else if ([action isEqual:@"devices"]) {
        dispatch_async(_queue, ^{ deliver([WSMeetingSource devices], nil); });
    } else if ([action isEqual:@"settings"]) {
        if (![self foreground]) { reply(nil, @"Open the Mac workspace first."); return; }
        WSRecordingSettings target = [options[@"target"] isEqual:@"microphone"]
            ? WSMicrophoneSettings : _recordingSettings;
        BOOL system = target == WSSystemOnlySettings ||
            (target == WSCallSettings &&
             [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] == AVAuthorizationStatusAuthorized);
        NSString *pane = system ? @"Privacy_ScreenCapture" : @"Privacy_Microphone";
        NSURL *url = [NSURL URLWithString:[@"x-apple.systempreferences:com.apple.preference.security?" stringByAppendingString:pane]];
        reply(nil, [NSWorkspace.sharedWorkspace openURL:url] ? nil : @"Open Privacy & Security in System Settings.");
    } else if ([action isEqual:@"prepareSpeech"] || [action isEqual:@"recognize"]) {
        [self speech:action options:options reply:deliver];
    } else if (!validKey(key)) {
        reply(nil, closed);
    } else if ([action isEqual:@"start"]) {
        if (_stream || ![self foreground]) { reply(nil, @"Finish the current recording and open the workspace."); return; }
        _recordingSettings = WSMicrophoneSettings;
        _recording = key;
        _member = member;
        _workspaceId = workspace;
        _stream = [WSMeetingStream new];
        [self begin:options resume:NO reply:reply];
    } else if (![_recording isEqual:key] || ![_member isEqual:member] || ![_workspaceId isEqual:workspace]) {
        reply(nil, closed);
    } else if ([action isEqual:@"release"]) {
        _recordingSettings = WSMicrophoneSettings;
        [self clear];
        reply(nil, nil);
    } else if ([action isEqual:@"resume"]) {
        [self begin:nil resume:YES reply:reply];
    } else if ([action isEqual:@"read"]) {
        WSMeetingStream *stream = _stream;
        dispatch_async(_queue, ^{ [stream read:deliver]; });
    } else if ([action isEqual:@"pause"] || [action isEqual:@"stop"]) {
        WSMeetingStream *stream = _stream;
        if (_pending) {
            WSReply pending = _pending;
            _pending = nil;
            pending(nil, closed);
            stream.cancelled = YES;
        }
        if ([action isEqual:@"stop"] || stream.cancelled) {
            _recordingSettings = WSMicrophoneSettings;
            _stream = nil;
            _recording = _member = _workspaceId = nil;
        }
        dispatch_async(_queue, ^{ [stream finish:deliver]; });
    } else reply(nil, @"Unknown recording action.");
}
@end

static char association;
void ws_configure_transcription(WKWebView *host, uint16_t port, WSRecordingOwner owner,
                                const uint8_t *bytes, size_t length) {
    WSTranscription *bridge = objc_getAssociatedObject(host, &association);
    if (!bridge) {
        bridge = [WSTranscription new];
        bridge.host = host;
        NSString *source = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        source = [source stringByReplacingOccurrencesOfString:@"/* native nonce */"
            withString:[NSString stringWithFormat:@"\"%@\"", bridge.nonce]];
        WKUserContentController *controller = host.configuration.userContentController;
        [controller addScriptMessageHandlerWithReply:bridge contentWorld:WKContentWorld.pageWorld
                                                name:@"workSystemTranscription"];
        [controller addUserScript:[[WKUserScript alloc] initWithSource:source
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
        [host addObserver:bridge forKeyPath:@"loading" options:0 context:NULL];
        [NSNotificationCenter.defaultCenter addObserver:bridge selector:@selector(windowClosed:)
            name:NSWindowWillCloseNotification object:nil];
        [NSWorkspace.sharedWorkspace.notificationCenter addObserver:bridge selector:@selector(sleeping:)
            name:NSWorkspaceWillSleepNotification object:nil];
        objc_setAssociatedObject(host, &association, bridge, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    [bridge clear];
    bridge.port = port;
    bridge.owner = owner;
}
