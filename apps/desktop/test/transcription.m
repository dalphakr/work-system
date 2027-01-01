// Feed virtual HAL buffers through the product callback and converter. No
// microphone, tap, browser, workspace, real account or permission is opened.
#import "transcription-hal.h"
#import "../src-tauri/src/meeting_sources.m"
#import "../src-tauri/src/meeting_audio.m"
#import "../src-tauri/src/transcription.m"

static int vaultReads;
static BOOL switched;
static BOOL switchDuringRead;
static bool testOwner(uint16_t port, const char *workspace, const char *member, uint8_t *scope) {
    if (port != 41325 || strcmp(workspace, "w") || strcmp(member, "one")) return false;
    memset(scope, switched ? 2 : 1, 32);
    return true;
}

@implementation WSRecordingVault
+ (void)startAt:(NSURL *)directory { abort(); }
+ (NSDictionary *)perform:(NSDictionary *)input owner:(NSData *)owner {
    assert(owner.length == 32 && [input[@"op"] isEqual:@"list"]);
    vaultReads++;
    if (switchDuringRead) switched = YES;
    return @{@"rows":@[@"fixture"]};
}
@end

@implementation WSLocalSpeech
+ (void)prepare:(NSString *)language reply:(void (^)(BOOL))reply { abort(); }
+ (void)recognize:(NSString *)language pcm:(NSString *)pcm final:(BOOL)final reply:(void (^)(NSArray *))reply { abort(); }
@end

@interface WSMeetingAudio (Virtual)
- (void)feed:(float *)mic app:(float *)app frames:(UInt32)frames time:(double)time;
- (void)checkOnNextRead;
@end

@implementation WSMeetingAudio (Virtual)
- (void)checkOnNextRead { _lastCheck = -1; }

- (void)feed:(float *)mic app:(float *)app frames:(UInt32)frames time:(double)time {
    struct { UInt32 count; AudioBuffer buffers[2]; } list = {
        app ? 2 : 1, {{2, frames * 8, mic}, {1, frames * 4, app}}
    };
    AudioTimeStamp timestamp = {.mSampleTime = time, .mFlags = kAudioTimeStampSampleTimeValid};
    _lastCheck = NSProcessInfo.processInfo.systemUptime;
    receiveAudio(0, NULL, (void *)&list, &timestamp, NULL, NULL, &_ring);
}
@end

static WSMeetingAudio *virtualInput(double rate, BOOL call, uint64_t offset) {
    WSMeetingSource *source = [WSMeetingSource new];
    if (call) source.app = @"virtual";
    WSMeetingAudio *audio = [[WSMeetingAudio alloc] initWithSource:source offset:offset];
    assert([audio configure:2 rate:rate]);
    return audio;
}

static NSArray *simulate(UInt32 rate, BOOL call, uint64_t offset, const float *left, const float *right, UInt32 count) {
    WSMeetingAudio *audio = virtualInput(rate, call, offset);
    NSString *error = nil;
    NSMutableArray *events = [NSMutableArray array];
    UInt32 pos = 0;
    while (pos < count) {
        @autoreleasepool {
            float mic[1024], app[512];
            UInt32 length = MIN(512, count - pos);
            for (UInt32 n = 0; n < length; n++) {
                float value = left ? left[pos + n] : (pos + n < rate ? 0.25f : -0.125f);
                mic[2 * n] = value;
                mic[2 * n + 1] = value;
                app[n] = right ? right[pos + n] : -0.5f;
            }
            [audio feed:mic app:call ? app : NULL frames:length time:pos];
            pos += length;
            if ((pos % 8192) == 0) [events addObjectsFromArray:[audio read:NO error:&error]];
            assert(!error);
        }
    }
    [events addObjectsFromArray:[audio read:YES error:&error]];
    assert(!error && events.count > 0);
    uint64_t samples[2] = {0};
    for (NSDictionary *event in events) {
        int track = [event[@"track"] isEqual:@"mic"] ? 0 : 1;
        assert([event[@"type"] isEqual:@"audio"] && (track == 0 || call));
        assert([event[@"startMs"] unsignedLongLongValue] == (offset + samples[track]) / 16);
        NSData *data = [[NSData alloc] initWithBase64EncodedString:event[@"pcm"] options:0];
        assert(data.length > 0 && data.length <= 16000 && !(data.length % 2));
        if (!left && data.length >= 400) {
            const int16_t *pcm = data.bytes;
            int expected = track == 1 ? -16384 : samples[track] < 16000 ? 8192 : -4096;
            assert(abs(pcm[data.length / 4] - expected) < 10);
        }
        samples[track] += data.length / 2;
    }
    assert(!call || samples[0] == samples[1]);
    assert(audio.sampleCount == offset + samples[0]);
    fprintf(stderr, "%u Hz %s, %llu output samples per track, %lu events\n",
            rate, call ? "call" : "room", samples[0], (unsigned long)events.count);
    assert(fabs((double)samples[0] - (double)count * 16000 / rate) <= 1.0);
    return events;
}

static void interruptions(void) {
    float data[1024] = {0};
    WSMeetingAudio *audio = virtualInput(16000, YES, 0);
    NSString *error = nil;
    [audio feed:data app:data frames:512 time:0];
    [audio feed:data app:data frames:512 time:1024];
    NSArray *tail = [audio read:YES error:&error];
    assert(error && tail.count == 2 && audio.sampleCount == 512);

    audio = virtualInput(16000, YES, 0);
    error = nil;
    [audio feed:data app:NULL frames:512 time:0];
    assert(![audio read:YES error:&error].count && error);
    error = nil;
    audio = virtualInput(16000, NO, 0);
    for (int i = 0; i < 96; i++) [audio feed:data app:NULL frames:512 time:i*512];
    [audio read:YES error:&error];
    assert(error);

    error = nil;
    audio = virtualInput(16000, YES, 0);
    for (int i = 0; i < 1024; i++) data[i] = 0.2f;
    float muted[512] = {0};
    for (int i = 0; i < 470 && !error; i++) {
        [audio feed:data app:muted frames:512 time:i*512];
        [audio read:NO error:&error];
    }
    assert([error isEqual:audioAccess]);
}

static AVAudioPCMBuffer *wav(const char *path) {
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
    AVAudioFile *file = [[AVAudioFile alloc] initForReading:url error:nil];
    assert(file.processingFormat.sampleRate == 16000 && file.processingFormat.channelCount == 1);
    AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:file.processingFormat
                                                           frameCapacity:(UInt32)file.length];
    assert([file readIntoBuffer:buffer error:nil]);
    return buffer;
}

static void helperSelection(void) {
    pid_t (^parent)(pid_t) = ^pid_t(pid_t pid) { return pid - 1; };
    NSString *base = @"/Apps/Zoom.app";
    NSString *helper = @"/Apps/Zoom.app/Contents/Frameworks/Audio.app/Contents/MacOS/Audio";
    assert(ownedHelper(base, helper, 501, 503, parent));
    assert(!ownedHelper(base, helper, 501, 405, parent));
    assert(!ownedHelper(base, @"/Apps/Zoom.app.fake/Contents/MacOS/Audio", 501, 503, parent));
    assert(!ownedHelper(base, @"/Apps/Browser.app/Contents/MacOS/Audio", 501, 503, parent));
    assert(!ownedHelper(base, helper, 501, 503, ^pid_t(pid_t pid) { return pid; }));
    assert(!validKey(@42) && !validKey(@"bad\nkey") && validKey(@"a-123"));
}

static WSMeetingStream *shortStream(void) {
    WSMeetingStream *stream = [WSMeetingStream new];
    stream.audio = virtualInput(16000, YES, 0);
    stream.timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_resume(stream.timer);
    float samples[1024];
    for (int i = 0; i < 1024; i++) samples[i] = 0.3f;
    [stream.audio feed:samples app:samples frames:512 time:0];
    return stream;
}

static void lifecycle(void) {
    WSMeetingStream *stream = shortStream();
    __block NSUInteger count = 0;
    [stream read:^(NSArray *events, NSString *error) {
        assert(!error && !events.count && count == 0);
        count++;
    }];
    [stream finish:^(NSArray *events, NSString *error) {
        assert(!error && events.count == 2 && count == 1);
        count++;
    }];
    assert(count == 2 && !stream.audio && !stream.timer && stream.offset == 512);
    [stream finish:^(NSArray *events, NSString *error) {
        assert(!error && !events.count);
    }];

    stream = shortStream();
    stream.lastRead = -3;
    [stream tick];
    assert(!stream.audio && !stream.timer && stream.tail.count == 3);
    [stream read:^(NSArray *events, NSString *error) {
        assert(!error && [events.lastObject[@"type"] isEqual:@"interrupted"]);
    }];
    assert(!stream.tail);
}

@interface MockFrame : NSObject
@property BOOL isMainFrame, isLoading, isKeyWindow;
@property NSInteger port;
@property NSURL *URL;
@property NSDictionary *body;
@end
@implementation MockFrame
- (id)webView { return self; }
- (id)window { return self; }
- (id)frameInfo { return self; }
- (id)securityOrigin { return self; }
- (id)attachedSheet { return nil; }
- (NSString *)host { return @"127.0.0.1"; }
- (NSString *)protocol { return @"http"; }
@end

static void isolation(void) {
    MockFrame *frame = [MockFrame new];
    frame.URL = [NSURL URLWithString:@"http://127.0.0.1:41325/"];
    frame.port = 41325;
    WSTranscription *bridge = [WSTranscription new];
    bridge.host = (id)frame;
    bridge.port = 41325;
    bridge.member = @"one";
    bridge.workspaceId = @"w";
    bridge.recording = @"test";
    bridge.stream = [WSMeetingStream new];
    frame.body = @{@"memberId":@"one", @"workspaceId":@"w", @"nonce":bridge.nonce, @"action":@"release", @"id":@"test"};
    __block int rejected = 0;
    WSReply deny = ^(id result, NSString *error) { assert(!result && error); rejected++; };
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:deny];
    frame.isMainFrame = YES;
    frame.port++;
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:deny];
    frame.port--;
    frame.isLoading = YES;
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:deny];
    frame.isLoading = NO;
    bridge.member = @"two";
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:deny];
    assert(bridge.stream && rejected == 4);
    bridge.member = @"one";
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:^(id result, NSString *error) {
        assert(!result && !error);
    }];
    assert(!bridge.stream);

    bridge.owner = testOwner;
    NSDictionary *options = @{@"workspaceId":@"w", @"memberId":@"one", @"op":@"list"};
    frame.body = @{@"memberId":@"one", @"workspaceId":@"w", @"nonce":bridge.nonce,
                   @"action":@"vault", @"options":options};
    frame.isMainFrame = NO;
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:deny];
    [bridge vault:options workspace:@"other" member:@"one" reply:deny];
    [bridge vault:options workspace:@"w" member:@"other" reply:deny];
    assert(rejected == 7 && !vaultReads);

    for (int i = 0; i < 2; i++) {
        switchDuringRead = i == 1;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [bridge vault:options workspace:@"w" member:@"one" reply:^(NSDictionary *result, NSString *error) {
            if (i == 0) assert(!error && [result[@"rows"] isEqual:@[@"fixture"]]);
            else assert(error && !result);
            dispatch_semaphore_signal(done);
        }];
        assert(!dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC)));
    }
    assert(vaultReads == 2);
}

static void assertClosed(void) {
    assert(!hal.running && !hal.proc && !hal.aggregate && !hal.tap);
}

// Use the same main-frame message entry point and serial capture queue as WK.
static id sendAction(WSTranscription *bridge, NSString *action, NSDictionary *options, BOOL fails) {
    MockFrame *frame = (id)bridge.host;
    frame.body = @{@"memberId":@"one", @"workspaceId":@"w", @"nonce":bridge.nonce,
                   @"action":action, @"id":@"fixture", @"options":options ?: @{}};
    __block BOOL done = NO;
    __block id answer;
    [bridge userContentController:(id)frame didReceiveScriptMessage:(id)frame replyHandler:^(id result, NSString *error) {
        assert(!done && (error != nil) == fails);
        answer = error ?: result;
        done = YES;
    }];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2];
    while (!done && deadline.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.001]];
    assert(done);
    return answer;
}

// Use half a second of speech or enough digital silence to detect a denied tap.
// The hardware clock need not start at zero.
static void feedHAL(BOOL silence) {
    assert(hal.running && hal.proc);
    UInt32 count = silence ? hal.rate : hal.rate / 2;
    float mic[1024], tap[512];
    for (int i = 0; i < 512; i++) {
        mic[2*i] = 0.125f;
        mic[2*i+1] = 0.375f;
        tap[i] = silence ? 0 : -0.5f;
    }
    for (UInt32 pos = 0; pos < count; pos += 512) {
        UInt32 frames = MIN(512, count - pos);
        struct { UInt32 count; AudioBuffer buffers[2]; } input = {0};
        if (hal.device == Mic || hal.withMic)
            input.buffers[input.count++] = (AudioBuffer){2, frames * 8, mic};
        if (hal.device == Aggregate)
            input.buffers[input.count++] = (AudioBuffer){1, frames * 4, tap};
        AudioTimeStamp stamp = {.mSampleTime = 32768 + pos, .mFlags = kAudioTimeStampSampleTimeValid};
        AudioBufferList output = {0};
        assert(!hal.proc(hal.device, &stamp, (void *)&input, &stamp, &output, &stamp, hal.context));
    }
}

static void checkTracks(NSArray *events, NSArray *tracks, unsigned offset) {
    assertClosed();
    assert([[events valueForKey:@"track"] isEqual:tracks]);
    for (NSDictionary *event in events) {
        assert([event[@"type"] isEqual:@"audio"] && [event[@"startMs"] isEqual:@(offset)]);
        NSData *data = [[NSData alloc] initWithBase64EncodedString:event[@"pcm"] options:0];
        assert(data.length == 16000);
        int expected = [event[@"track"] isEqual:@"mic"] ? 8192 : -16384;
        assert(abs(((const int16_t *)data.bytes)[4000] - expected) < 10);
    }
}

static void expectInterruption(WSTranscription *bridge, NSString *fragment) {
    dispatch_sync(bridge.queue, ^{
        WSMeetingStream *stream = bridge.stream;
        [stream.audio checkOnNextRead];
        [stream read:^(NSArray *events, NSString *error) {
            assert(!error && [events.lastObject[@"type"] isEqual:@"interrupted"]);
            assert([events.lastObject[@"message"] containsString:fragment]);
        }];
        [stream tick];
        assert(!stream.audio);
    });
    assertClosed();
}

static void captureModes(void) {
    __attribute__((objc_precise_lifetime)) MockFrame *frame = [MockFrame new];
    frame.URL = [NSURL URLWithString:@"http://127.0.0.1:41325/"];
    frame.port = 41325;
    frame.isMainFrame = frame.isKeyWindow = YES;
    WSTranscription *bridge = [WSTranscription new];
    bridge.host = (id)frame;
    bridge.port = 41325;
    bridge.owner = testOwner;
    switched = NO;
    hal.rate = 48000;
    hal.permission = AVAuthorizationStatusDenied;
    NSDictionary *room = @{@"source":@"room"};
    NSDictionary *only = @{@"source":@"call", @"appId":@"system-audio", @"microphoneId":@"off"};
    NSDictionary *mixed = @{@"source":@"call", @"appId":@"system-audio", @"microphoneId":@"mic-11"};
    NSDictionary *devices = sendAction(bridge, @"devices", nil, NO);
    assert([devices[@"systemAudio"] isEqual:@YES] && ![devices[@"apps"] count]);
    assert([devices[@"permission"] isEqual:@"denied"] && !hal.prompts);
    hal.unsupported = YES;
    assert([sendAction(bridge, @"devices", nil, NO)[@"systemAudio"] isEqual:@NO]);
    sendAction(bridge, @"start", only, YES);
    hal.unsupported = NO;
    frame.isKeyWindow = NO;
    sendAction(bridge, @"start", only, YES);
    frame.isKeyWindow = YES;
    hal.appOpen = hal.appAudio = YES;
    devices = sendAction(bridge, @"devices", nil, NO);
    assert([devices[@"apps"] count] == 1 && [devices[@"microphones"] count] == 1);
    NSString *key = devices[@"apps"][0][@"id"];
    assert([key hasPrefix:@"meeting-"] && [devices[@"microphones"][0][@"id"] isEqual:@"mic-11"]);
    NSDictionary *focused = @{@"source":@"call", @"appId":key};
    for (NSDictionary *bad in @[
        @{@"source":@"call"}, @{@"source":@"call", @"appId":@42},
        @{@"source":@"call", @"appId":@"system-audio "},
        @{@"source":@"call", @"appId":@"system-audio", @"microphoneId":@"mic-999"},
        @{@"source":@"room", @"microphoneId":@"off"},
        @{@"source":@"call", @"appId":key, @"microphoneId":@"off"},
        @{@"source":@"room", @"appId":@"system-audio"},
        @{@"source":@"mac", @"appId":@"system-audio", @"microphoneId":@"off"}
    ]) sendAction(bridge, @"start", bad, YES);
    assert(!hal.starts && !hal.prompts && !hal.globalTaps && !hal.appTaps);
    assertClosed();
    fprintf(stderr, "Discovery and invalid sources: capability separate, no fallback or automatic start\n");

    hal.appOpen = hal.appAudio = NO;
    hal.forbidMic = hal.unplugged = hal.muted = YES;
    bridge.owner = NULL;
    sendAction(bridge, @"start", only, YES);
    assert(!hal.globalTaps);
    bridge.owner = testOwner;
    sendAction(bridge, @"start", only, NO);
    assert(hal.globalTaps == 1 && !hal.withMic);
    feedHAL(NO);
    checkTracks(sendAction(bridge, @"pause", nil, NO), @[@"app"], 0);
    hal.rate = 44100;
    hal.permission = AVAuthorizationStatusNotDetermined;
    sendAction(bridge, @"resume", room, NO);
    assert(hal.globalTaps == 2 && !hal.withMic);
    feedHAL(NO);
    checkTracks(sendAction(bridge, @"stop", nil, NO), @[@"app"], 500);
    sendAction(bridge, @"resume", nil, YES);
    sendAction(bridge, @"start", focused, YES);
    assert(!hal.prompts && !hal.appTaps && hal.globalTaps == 2);
    fprintf(stderr, "System only: 48000 to 44100 Hz across pause, app at 0/500 ms, zero mic queries or prompts\n");

    for (enum Failure step = CreateTap; step <= StartIO; step++) {
        hal.failure = step;
        NSString *error = sendAction(bridge, @"start", only, YES);
        assert([error isEqual:step == Format ? formatChanged : systemAccess]);
        assertClosed();
        assert(!bridge.stream);
    }
    // The previous system-only start failed. Setup now reports a mic denial.
    // An explicit target takes precedence for just this user action.
    NSDictionary *micSettings = @{@"target":@"microphone"};
    frame.isKeyWindow = NO;
    sendAction(bridge, @"settings", micSettings, YES);
    assert(!settingsURL);
    frame.isKeyWindow = YES;
    sendAction(bridge, @"settings", micSettings, NO);
    assert([settingsURL.absoluteString hasSuffix:@"?Privacy_Microphone"] && !hal.prompts);
    sendAction(bridge, @"settings", nil, NO);
    assert([settingsURL.absoluteString hasSuffix:@"?Privacy_ScreenCapture"]);
    fprintf(stderr, "Settings after system-only failure: foreground mic target overrides the recorded fallback\n");
    hal.failure = None;
    sendAction(bridge, @"start", only, NO);
    hal.rate = 48000;
    expectInterruption(bridge, formatChanged);
    sendAction(bridge, @"stop", nil, NO);
    sendAction(bridge, @"start", only, NO);
    feedHAL(YES);
    NSArray *tail = sendAction(bridge, @"stop", nil, NO);
    assert([tail.lastObject[@"type"] isEqual:@"interrupted"]);
    assert([tail.lastObject[@"message"] isEqual:systemAccess]);
    assertClosed();
    assert(!hal.prompts);
    fprintf(stderr, "Tap-only failures: six cleanup paths, system settings, rate change, silent tap\n");

    hal.forbidMic = hal.unplugged = hal.muted = NO;
    unsigned before = hal.globalTaps;
    assert([sendAction(bridge, @"start", mixed, YES) isEqual:denied]);
    assert(hal.prompts == 1 && hal.globalTaps == before);
    assert([sendAction(bridge, @"start", mixed, YES) isEqual:denied]);
    sendAction(bridge, @"settings", nil, NO);
    assert([settingsURL.absoluteString hasSuffix:@"?Privacy_Microphone"]);
    assert(hal.prompts == 1 && hal.globalTaps == before);
    hal.permission = AVAuthorizationStatusNotDetermined;
    onGrant = ^{ frame.isKeyWindow = NO; };
    assert([sendAction(bridge, @"start", mixed, YES) isEqual:closed]);
    assert(hal.globalTaps == before && !bridge.stream);
    onGrant = nil;
    frame.isKeyWindow = YES;
    sendAction(bridge, @"start", mixed, NO);
    assert(hal.withMic && hal.globalTaps == before + 1);
    sendAction(bridge, @"settings", nil, NO);
    assert([settingsURL.absoluteString hasSuffix:@"?Privacy_ScreenCapture"]);
    feedHAL(NO);
    checkTracks(sendAction(bridge, @"pause", nil, NO), (@[@"mic", @"app"]), 0);
    sendAction(bridge, @"resume", only, NO);
    assert(hal.withMic && hal.globalTaps == before + 2);
    hal.unplugged = YES;
    expectInterruption(bridge, @"disconnected");
    sendAction(bridge, @"resume", only, YES);
    assertClosed();
    hal.unplugged = NO;
    sendAction(bridge, @"resume", nil, NO);
    feedHAL(NO);
    checkTracks(sendAction(bridge, @"stop", nil, NO), (@[@"mic", @"app"]), 500);
    sendAction(bridge, @"start", @{@"source":@"call", @"appId":@"system-audio", @"microphoneId":@"default"}, NO);
    assert(hal.withMic && hal.globalTaps == before + 4);
    sendAction(bridge, @"stop", nil, NO);
    assertClosed();
    fprintf(stderr, "System and mic: explicit/default mic, denial, focus loss, synchronized tracks, unplug and same-source resume\n");

    before = hal.globalTaps;
    hal.appOpen = YES;
    sendAction(bridge, @"start", focused, YES);
    hal.appAudio = YES;
    sendAction(bridge, @"start", focused, NO);
    assert(hal.withMic && hal.appTaps == 1);
    feedHAL(NO);
    checkTracks(sendAction(bridge, @"pause", nil, NO), (@[@"mic", @"app"]), 0);
    sendAction(bridge, @"resume", only, NO);
    assert(hal.appTaps == 2);
    hal.appOpen = NO;
    expectInterruption(bridge, @"app closed");
    sendAction(bridge, @"resume", only, YES);
    sendAction(bridge, @"stop", nil, NO);
    sendAction(bridge, @"start", room, NO);
    assert(hal.device == Mic && !hal.tap);
    feedHAL(NO);
    checkTracks(sendAction(bridge, @"stop", nil, NO), @[@"mic"], 0);
    assert(hal.globalTaps == before && hal.appTaps == 2);
    fprintf(stderr, "App isolation and room/voice: selected process only, closed app stops, mic alone has no tap\n");
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc > 1) {
            AVAudioPCMBuffer *mic = wav(argv[1]), *app = argc > 2 ? wav(argv[2]) : nil;
            if (app) assert(app.frameLength == mic.frameLength);
            NSArray *events = simulate(16000, app != nil, 0, mic.floatChannelData[0],
                                       app ? app.floatChannelData[0] : NULL, mic.frameLength);
            NSData *json = [NSJSONSerialization dataWithJSONObject:events options:0 error:nil];
            assert(fwrite(json.bytes, 1, json.length, stdout) == json.length);
            return 0;
        }
        helperSelection();
        lifecycle();
        isolation();
        captureModes();
        simulate(16000, NO, 0, NULL, NULL, 16578);
        simulate(44100, YES, 16578, NULL, NULL, 44100 * 4 + 2131);
        simulate(48000, YES, 0, NULL, NULL, 48000 * 2 + 27);
        simulate(48000, NO, 321, NULL, NULL, 1536);
        interruptions();
    }
    return 0;
}
