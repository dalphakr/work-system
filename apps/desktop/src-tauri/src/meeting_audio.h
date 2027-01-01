#import <AVFoundation/AVFoundation.h>
#import <CoreAudio/CoreAudio.h>

// HAL identifiers and process membership stay native. The page gets opaque
// selection keys, never an executable path or microphone hardware UID.
@interface WSMeetingSource : NSObject
@property AudioDeviceID mic;
@property NSString *uid;
@property (copy) NSString *app;
@property (readonly) BOOL systemAudio;
@property (readonly) BOOL microphoneOff;
@property (readonly) BOOL hasTap;
@property NSSet<NSNumber *> *processes;
+ (NSDictionary *)devices;
+ (instancetype)resolve:(NSDictionary *)options error:(NSString **)error;
- (NSString *)check;
- (NSString *)prepare;
@end

@interface WSMeetingAudio : NSObject
@property (readonly) uint64_t sampleCount;
- (instancetype)initWithSource:(WSMeetingSource *)source offset:(uint64_t)offset;
- (NSString *)start;
- (NSArray *)read:(BOOL)finish error:(NSString **)error;
- (void)close;
@end
