// cover: Handoff's fake lock screen (extra), so Claude can still use the screen while you're away.
// Installed by `handoff extras install cover`, which builds it to ~/.claude-watch-notes/bin/cover.
//
// The Mac never really locks while this runs. Instead, when the lid closes or nobody has touched the
// Mac for 5 minutes (and nothing is playing a video), a lock screen of ours covers every display and takes the keyboard and mouse.
// It opens with your real Mac password, checked by macOS (OpenDirectory), never stored.
// Claude lifts it while it uses the screen: a Claude Code hook runs `cover lift`, which writes "lift-until" (ms).
//
// It's weaker than the real lock, on purpose:
//   Ctrl+Option+Cmd+Shift+U   gets past it without the password (in case it's broken)
//   if it stops responding for 15 seconds, it quits by itself
// Force Quit (Cmd+Option+Esc) is switched off while it covers.
//
// With the lid closed a MacBook has no display, so this also makes a screen in software
// (CGVirtualDisplay, as Sidecar uses) that mirrors the built-in one while the lid is open. With a monitor plugged
// in it does neither: no screen in software, and closing the lid doesn't cover (going idle still does).
//
// Its picture: "coverWallpaper" in ~/.claude-watch-notes/extras.json, an image's path or "desktop"
// (your desktop picture); dark grey without one. Set with `handoff extras cover wallpaper`. A moving desktop
// (Macintosh, Aerials) has no picture file: then it takes a still of it each time it covers (needs Screen Recording).
//
//   cover run        what the LaunchAgent runs
//   cover test       shows the lock screen now (the shortcut or your password closes it; quits after 60 s)
//   cover test switch   the same, with Switch User's picker open
//   cover lift [N]   lifts it for N seconds (default 120): what the Claude Code hook runs

#import <AppKit/AppKit.h>
#import <dlfcn.h>
#import <CoreGraphics/CoreGraphics.h>
#import <IOKit/IOKitLib.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <OpenDirectory/OpenDirectory.h>
#import <CoreImage/CoreImage.h>
#import <QuartzCore/QuartzCore.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

// ---------- the screen in software (private API, declared here) ----------

@class CGVirtualDisplay;
@interface CGVirtualDisplayDescriptor : NSObject
@property(retain, nonatomic) dispatch_queue_t queue;
@property(retain, nonatomic) NSString *name;
@property(nonatomic) unsigned int maxPixelsHigh, maxPixelsWide, serialNum, productID, vendorID;
@property(nonatomic) CGSize sizeInMillimeters;
@property(copy, nonatomic) void (^terminationHandler)(id, CGVirtualDisplay *);
@end
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)rate;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(retain, nonatomic) NSArray *modes;
@property(nonatomic) unsigned int hiDPI;
@end
@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property(readonly, nonatomic) unsigned int displayID;
@end

static CGVirtualDisplay *virtualScreen;

static CGDirectDisplayID builtIn(void) {
    CGDirectDisplayID ids[16];
    uint32_t n = 0;
    CGGetOnlineDisplayList(16, ids, &n);
    for (uint32_t i = 0; i < n; i++) if (CGDisplayIsBuiltin(ids[i])) return ids[i];
    return kCGNullDirectDisplay;
}

// A real monitor plugged in (not the built-in screen, not ours): then the lid closed is just clamshell mode.
static BOOL monitorPlugged(void) {
    CGDirectDisplayID ids[16];
    uint32_t n = 0;
    CGGetOnlineDisplayList(16, ids, &n);
    for (uint32_t i = 0; i < n; i++) if (!CGDisplayIsBuiltin(ids[i]) && CGDisplayVendorNumber(ids[i]) != 0x4846) return YES;
    return NO;
}

static void makeVirtualScreen(void);

// The screen in software only while there's no monitor: with one, it would be an extra screen windows wander onto.
static void fitVirtualScreen(void) {
    if (monitorPlugged()) {
        if (virtualScreen) NSLog(@"cover: a monitor is plugged in, so no screen in software");
        virtualScreen = nil; // released: it goes away
    } else if (!virtualScreen) makeVirtualScreen();
}

static void mirror(void) {
    CGDirectDisplayID b = builtIn();
    if (!virtualScreen || b == kCGNullDirectDisplay || CGDisplayMirrorsDisplay(virtualScreen.displayID) == b) return;
    CGDisplayConfigRef config;
    if (CGBeginDisplayConfiguration(&config) != kCGErrorSuccess) return;
    CGConfigureDisplayMirrorOfDisplay(config, virtualScreen.displayID, b);
    if (CGCompleteDisplayConfiguration(config, kCGConfigureForSession) != kCGErrorSuccess) CGCancelDisplayConfiguration(config);
}

static void displaysChanged(CGDirectDisplayID d, CGDisplayChangeSummaryFlags flags, void *info) {
    if (flags & kCGDisplayBeginConfigurationFlag) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ fitVirtualScreen(); mirror(); });
}

static void makeVirtualScreen(void) {
    static BOOL registered;
    if (!registered) CGDisplayRegisterReconfigurationCallback(displaysChanged, NULL);
    registered = YES;
    if (monitorPlugged()) return;
    CGDirectDisplayID b = builtIn();
    if (b == kCGNullDirectDisplay) b = CGMainDisplayID();
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(b);
    unsigned int w = mode ? (unsigned int)CGDisplayModeGetWidth(mode) : 1470;
    unsigned int h = mode ? (unsigned int)CGDisplayModeGetHeight(mode) : 956;
    if (mode) CGDisplayModeRelease(mode);
    CGVirtualDisplayDescriptor *d = [[CGVirtualDisplayDescriptor alloc] init];
    d.queue = dispatch_get_main_queue();
    d.name = @"Handoff";
    d.maxPixelsWide = w * 2;
    d.maxPixelsHigh = h * 2;
    d.sizeInMillimeters = CGSizeMake(w * 25.4 / 110, h * 25.4 / 110);
    d.vendorID = 0x4846; d.productID = 1; d.serialNum = 1;
    d.terminationHandler = ^(id _, CGVirtualDisplay *__) { virtualScreen = nil; };
    virtualScreen = [[CGVirtualDisplay alloc] initWithDescriptor:d];
    CGVirtualDisplaySettings *s = [[CGVirtualDisplaySettings alloc] init];
    s.hiDPI = 1;
    s.modes = @[ [[CGVirtualDisplayMode alloc] initWithWidth:w height:h refreshRate:60] ];
    if (!virtualScreen || ![virtualScreen applySettings:s]) {
        // Often the last run's screen is still going away: try again in a while.
        static BOOL said;
        if (!said) NSLog(@"cover: no screen in software yet; with the lid closed the Mac may lock for real. Trying again every 10 seconds");
        said = YES;
        virtualScreen = nil;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ if (!virtualScreen) makeVirtualScreen(); });
        return;
    }
    NSLog(@"cover: made the screen in software");
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ mirror(); });
}

// ---------- state ----------

static NSString *handoffDir(void) { return [NSHomeDirectory() stringByAppendingPathComponent:@".claude-watch-notes"]; }
static NSString *home(NSString *name) { return [[handoffDir() stringByAppendingPathComponent:@"cover"] stringByAppendingPathComponent:name]; }
static const double IDLE = 5 * 60;
static BOOL armed, testing;
static volatile BOOL covering; // read by the watchdog thread
static NSMutableArray<NSWindow *> *covers;
static NSSecureTextField *field;
static NSTextField *hint, *clockLabel, *dateLabel;
static NSView *pill;                       // the password box's frosted background: it shakes at a wrong password
static NSButton *go;                       // the arrow, once something is typed
static NSMutableArray<CALayer *> *blurs;   // the picture blurred: it fades in once you start typing
static BOOL typedSomething;

static BOOL lidClosed(void) {
    io_service_t root = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"));
    if (!root) return NO;
    CFTypeRef v = IORegistryEntryCreateCFProperty(root, CFSTR("AppleClamshellState"), kCFAllocatorDefault, 0);
    IOObjectRelease(root);
    BOOL closed = v && CFGetTypeID(v) == CFBooleanGetTypeID() && CFBooleanGetValue(v);
    if (v) CFRelease(v);
    return closed;
}

static BOOL lifted(void) {
    NSString *until = [NSString stringWithContentsOfFile:home(@"lift-until") encoding:NSUTF8StringEncoding error:nil];
    return until && until.doubleValue > NSDate.date.timeIntervalSince1970 * 1000;
}

// The account picked under Switch User; nil: yours.
static NSString *who;

// The real Mac password of that account, checked by macOS. Never written anywhere.
static BOOL rightPassword(NSString *password, NSString *account) {
    NSError *e = nil;
    ODNode *node = [ODNode nodeWithSession:ODSession.defaultSession type:kODNodeTypeLocalNodes error:&e];
    ODRecord *me = [node recordWithRecordType:kODRecordTypeUsers name:account ?: NSUserName() attributes:nil error:&e];
    return me && [me verifyPassword:password error:&e];
}

// ---------- the lock screen ----------

@interface Cover : NSWindow
@end
@implementation Cover
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
@end

static void hideCover(void);
static void letIn(const char *how) {
    armed = NO;
    hideCover();
    if (testing) { printf("cover test: let in by %s\n", how); fflush(stdout); exit(0); }
}

// Switch User, once the other account's password was right: macOS's login window, where they pick their account
// and type their password once more (macOS always asks there; it doesn't let apps pick the account for them).
// Down a moment later, so your desktop never shows in between.
static void toLoginWindow(void) {
    void *login = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY);
    int (*toList)(void) = login ? (int (*)(void))dlsym(login, "SACSwitchToLoginWindow") : NULL;
    if (!toList) { hint.stringValue = @"Can't switch users on this Mac"; return; }
    if (testing) { printf("cover test: right password for %s, switching\n", who.UTF8String); fflush(stdout); }
    hint.stringValue = @"Switching…";
    toList();
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ letIn("Switch User"); });
}

static void submit(void) {
    if (!field.enabled) return;
    NSString *password = field.stringValue, *account = who;
    field.stringValue = @"";
    field.enabled = NO;
    hint.stringValue = @"Checking…";
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        BOOL ok = rightPassword(password, account);
        dispatch_async(dispatch_get_main_queue(), ^{
            field.enabled = YES;
            if (ok && account) { toLoginWindow(); return; }
            if (ok) { hint.stringValue = @""; letIn("your password"); return; }
            hint.stringValue = @"Wrong password";
            CAKeyframeAnimation *shake = [CAKeyframeAnimation animationWithKeyPath:@"transform.translation.x"];
            shake.values = @[ @0, @-14, @14, @-10, @10, @-5, @5, @0 ];
            shake.duration = 0.45;
            [pill.layer addAnimation:shake forKey:@"shake"];
            if (testing) { printf("cover test: wrong password, stayed locked\n"); fflush(stdout); }
            [field.window makeFirstResponder:field];
        });
    });
}

static void updateTyping(void);

// ---------- Switch User: a picker of this Mac's accounts, inside the cover ----------
// Picking another account asks for that account's password (checked by macOS); only a right one goes on to
// macOS's login window. So pressing buttons gets nobody anywhere, and Claude keeps the screen till then.

static NSView *avatar(CGFloat size, NSString *account, NSString *fullName);
static NSTextField *label(NSString *s, CGFloat size, NSFontWeight weight, CGFloat white);
static NSView *faceView, *picker;
static NSTextField *nameLabel;
static NSButton *switchButton;
static id typed;

// This Mac's accounts (not system ones), yours first: [{name, full}].
static NSArray<NSDictionary *> *accounts(void) {
    NSMutableArray *list = [NSMutableArray arrayWithObject:@{ @"name": NSUserName(), @"full": NSFullUserName() }];
    ODNode *node = [ODNode nodeWithSession:ODSession.defaultSession type:kODNodeTypeLocalNodes error:nil];
    ODQuery *q = [ODQuery queryWithNode:node forRecordTypes:kODRecordTypeUsers attribute:nil matchType:kODMatchAny
        queryValues:nil returnAttributes:@[ kODAttributeTypeUniqueID, kODAttributeTypeFullName ] maximumResults:0 error:nil];
    for (ODRecord *user in [q resultsAllowingPartial:NO error:nil]) {
        int uid = [[[user valuesForAttribute:kODAttributeTypeUniqueID error:nil] firstObject] intValue];
        if (uid < 500 || uid == (int)getuid() || [user.recordName hasPrefix:@"_"]) continue;
        NSString *full = [[user valuesForAttribute:kODAttributeTypeFullName error:nil] firstObject];
        [list addObject:@{ @"name": user.recordName, @"full": [full isKindOfClass:NSString.class] && full.length ? full : user.recordName }];
    }
    return list;
}

static void setSwitchTitle(NSString *title) {
    switchButton.attributedTitle = [[NSAttributedString alloc] initWithString:title
        attributes:@{ NSForegroundColorAttributeName: [NSColor colorWithWhite:1 alpha:0.85], NSFontAttributeName: [NSFont systemFontOfSize:12 weight:NSFontWeightMedium] }];
}

// Everyone's picture and name in a row, where your own picture was.
static void showPicker(void) {
    NSView *content = faceView.superview;
    if (!content) return;
    NSArray *list = accounts();
    CGFloat a = 72, step = 130, W = content.bounds.size.width;
    CGFloat y = faceView.frame.origin.y - 26;
    picker = [[NSView alloc] initWithFrame:NSMakeRect((W - step * list.count) / 2, y, step * list.count, a + 30)];
    [list enumerateObjectsUsingBlock:^(NSDictionary *acc, NSUInteger i, BOOL *stop) {
        NSView *face = avatar(a, acc[@"name"], acc[@"full"]);
        face.frame = NSMakeRect(i * step + (step - a) / 2, 30, a, a);
        NSTextField *name = label(acc[@"full"], 14, NSFontWeightSemibold, 1);
        name.lineBreakMode = NSLineBreakByTruncatingTail;
        name.frame = NSMakeRect(i * step, 0, step, 20);
        NSButton *tap = [NSButton buttonWithTitle:@"" target:typed action:@selector(pick:)];
        tap.bordered = NO;
        tap.transparent = YES;
        tap.tag = (NSInteger)i;
        tap.frame = NSMakeRect(i * step, 0, step, a + 30);
        for (NSView *v in @[ face, name, tap ]) [picker addSubview:v];
    }];
    [content addSubview:picker];
    for (NSView *v in @[ faceView, nameLabel, pill ]) v.hidden = YES;
    hint.stringValue = @"";
    setSwitchTitle(@"Back");
}

// An account from the picker (nil: yours): its picture and name, and the password box asks for its password.
static void choose(NSDictionary *account) {
    [picker removeFromSuperview];
    picker = nil;
    who = account[@"name"];
    NSView *content = faceView.superview;
    NSView *face = avatar(faceView.frame.size.width, who ?: NSUserName(), account[@"full"] ?: NSFullUserName());
    face.frame = faceView.frame;
    [content replaceSubview:faceView with:face];
    faceView = face;
    nameLabel.stringValue = account[@"full"] ?: NSFullUserName();
    for (NSView *v in @[ faceView, nameLabel, pill ]) v.hidden = NO;
    field.stringValue = @"";
    hint.stringValue = @"";
    setSwitchTitle(who ? @"Back" : @"Switch User");
    [field.window makeFirstResponder:field];
}

@interface Typed : NSObject <NSTextFieldDelegate>
@end
@implementation Typed
- (void)go:(id)sender { submit(); }
- (void)switchUser:(id)sender { if (picker || who) choose(nil); else showPicker(); }
- (void)pick:(NSButton *)sender { NSDictionary *a = accounts()[sender.tag]; choose([a[@"name"] isEqual:NSUserName()] ? nil : a); }
- (void)controlTextDidChange:(NSNotification *)n { updateTyping(); }
- (BOOL)control:(NSControl *)c textView:(NSTextView *)tv doCommandBySelector:(SEL)sel {
    if (sel != @selector(insertNewline:)) return NO;
    submit();
    return YES;
}
@end

// macOS may not let us in front, and then keys would go to the app behind the cover. While it's up,
// a keyboard listener takes every key: into the password box, or the shortcut. (Needs Accessibility.)
static CFMachPortRef tap;
static CGEventRef keys(CGEventTapProxy proxy, CGEventType type, CGEventRef e, void *info) {
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) { CGEventTapEnable(tap, true); return e; }
    if (!covers.count) return e;
    // Cmd+Option+Esc: swallowed, so Force Quit can't open (or quit the cover) while it's up.
    if (type == kCGEventKeyDown) {
        CGEventFlags fq = kCGEventFlagMaskCommand | kCGEventFlagMaskAlternate;
        if ((CGEventGetFlags(e) & fq) == fq && CGEventGetIntegerValueField(e, kCGKeyboardEventKeycode) == 53) return NULL;
    }
    if (NSApp.isActive && field.window.isKeyWindow) return e; // in front: the password box gets them as usual
    if (type != kCGEventKeyDown) return NULL;
    CGEventFlags all = kCGEventFlagMaskControl | kCGEventFlagMaskAlternate | kCGEventFlagMaskCommand | kCGEventFlagMaskShift;
    CGKeyCode code = (CGKeyCode)CGEventGetIntegerValueField(e, kCGKeyboardEventKeycode);
    if ((CGEventGetFlags(e) & all) == all && code == 32 /* U */) { letIn("the shortcut"); return NULL; }
    if (code == 36 || code == 76) submit();                                   // Return, Enter
    else if (code == 51) { NSString *v = field.stringValue; if (v.length) field.stringValue = [v substringToIndex:v.length - 1]; } // Delete
    else if (code == 53) field.stringValue = @"";                             // Escape
    else if (!(CGEventGetFlags(e) & (kCGEventFlagMaskCommand | kCGEventFlagMaskControl))) {
        UniChar chars[8]; UniCharCount n = 0;
        CGEventKeyboardGetUnicodeString(e, 8, &n, chars);
        if (n && field.enabled) field.stringValue = [field.stringValue stringByAppendingString:[NSString stringWithCharacters:chars length:n]];
    }
    return NULL;
}

static NSTextField *label(NSString *s, CGFloat size, NSFontWeight weight, CGFloat white) {
    NSTextField *t = [NSTextField labelWithString:s];
    t.font = [NSFont systemFontOfSize:size weight:weight];
    t.textColor = [NSColor colorWithWhite:white alpha:1];
    t.alignment = NSTextAlignmentCenter;
    return t;
}

static void center(NSControl *v, NSRect in, CGFloat y, CGFloat width) {
    [v sizeToFit];
    CGFloat w = width ?: v.frame.size.width;
    v.frame = NSMakeRect((in.size.width - w) / 2, y, w, v.frame.size.height);
}

// The picture behind the clock: read each time it covers, so a new one applies without a restart.
// *moving: it's "desktop", but the desktop is a moving wallpaper with no picture file (take a still of it instead).
static NSImage *wallpaper(NSScreen *screen, BOOL *moving) {
    *moving = NO;
    NSData *json = [NSData dataWithContentsOfFile:[handoffDir() stringByAppendingPathComponent:@"extras.json"]];
    NSDictionary *extras = json ? [NSJSONSerialization JSONObjectWithData:json options:0 error:nil] : nil;
    id choice = [extras isKindOfClass:NSDictionary.class] ? extras[@"coverWallpaper"] : nil;
    if (![choice isKindOfClass:NSString.class] || ![choice length]) return nil;
    NSURL *url = [choice isEqual:@"desktop"] ? [NSWorkspace.sharedWorkspace desktopImageURLForScreen:screen] : [NSURL fileURLWithPath:choice];
    // A moving wallpaper has no picture: macOS answers with its default one, which isn't yours.
    if ([choice isEqual:@"desktop"] && [url.path hasPrefix:@"/System/Library/CoreServices/"]) { *moving = YES; return nil; }
    return url ? [[NSImage alloc] initWithContentsOfURL:url] : nil;
}

// A still of the desktop as it looks now, without windows or icons: what's on screen at desktop level only.
// Needs Screen Recording; without it the cover stays grey (said once in the log).
static void snapshotDesktop(NSScreen *screen, void (^done)(CGImageRef)) {
    if (@available(macOS 14, *)) {
        CGDirectDisplayID shown = [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *content, NSError *error) {
            SCDisplay *display = nil;
            for (SCDisplay *d in content.displays) if (d.displayID == shown) display = d;
            if (!display) {
                static BOOL said;
                if (!said) NSLog(@"cover: can't take a still of your moving wallpaper (allow cover under Screen Recording): %@", error.localizedDescription ?: @"screen not found");
                said = YES;
                return;
            }
            NSInteger icons = CGWindowLevelForKey(kCGDesktopIconWindowLevelKey);
            NSMutableArray<SCWindow *> *above = [NSMutableArray array]; // icons, windows, the Dock, the cover itself
            for (SCWindow *w in content.windows) if (w.windowLayer >= icons) [above addObject:w];
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:above];
            SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
            config.width = (size_t)(filter.contentRect.size.width * filter.pointPixelScale);
            config.height = (size_t)(filter.contentRect.size.height * filter.pointPixelScale);
            config.showsCursor = NO;
            [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef image, NSError *e) {
                if (!image) { NSLog(@"cover: no still of your moving wallpaper: %@", e.localizedDescription); return; }
                CGImageRetain(image);
                dispatch_async(dispatch_get_main_queue(), ^{ done(image); CGImageRelease(image); });
            }];
        }];
    }
}

// An account's picture, as on the login window; initials in a circle without one.
static NSImage *accountPicture(NSString *account) {
    ODNode *node = [ODNode nodeWithSession:ODSession.defaultSession type:kODNodeTypeLocalNodes error:nil];
    ODRecord *me = [node recordWithRecordType:kODRecordTypeUsers name:account attributes:@[ kODAttributeTypeJPEGPhoto, kODAttributeTypePicture ] error:nil];
    NSData *jpeg = [[me valuesForAttribute:kODAttributeTypeJPEGPhoto error:nil] firstObject];
    NSImage *picture = [jpeg isKindOfClass:NSData.class] ? [[NSImage alloc] initWithData:jpeg] : nil;
    NSString *path = [[me valuesForAttribute:kODAttributeTypePicture error:nil] firstObject];
    if (!picture && [path isKindOfClass:NSString.class]) picture = [[NSImage alloc] initWithContentsOfFile:path];
    return picture;
}

static NSView *avatar(CGFloat size, NSString *account, NSString *fullName) {
    NSView *v = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, size, size)];
    v.wantsLayer = YES;
    v.layer.cornerRadius = size / 2;
    v.layer.masksToBounds = YES;
    v.layer.borderWidth = 1;
    v.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.25].CGColor;
    NSImage *picture = accountPicture(account);
    if (picture) {
        v.layer.contents = picture;
        v.layer.contentsGravity = kCAGravityResizeAspectFill;
        return v;
    }
    CAGradientLayer *g = [CAGradientLayer layer];
    g.frame = v.bounds;
    g.colors = @[ (id)[NSColor colorWithWhite:0.62 alpha:1].CGColor, (id)[NSColor colorWithWhite:0.42 alpha:1].CGColor ];
    [v.layer addSublayer:g];
    NSPersonNameComponents *name = [[NSPersonNameComponentsFormatter alloc] personNameComponentsFromString:fullName];
    NSPersonNameComponentsFormatter *f = [[NSPersonNameComponentsFormatter alloc] init];
    f.style = NSPersonNameComponentsFormatterStyleAbbreviated;
    NSTextField *initials = [NSTextField labelWithString:name ? [f stringFromPersonNameComponents:name] : @""];
    initials.font = [NSFont systemFontOfSize:size * 0.4 weight:NSFontWeightMedium];
    initials.textColor = NSColor.whiteColor;
    initials.alignment = NSTextAlignmentCenter;
    [initials sizeToFit];
    initials.frame = NSMakeRect(0, (size - initials.frame.size.height) / 2, size, initials.frame.size.height);
    [v addSubview:initials];
    return v;
}

// The picture, soft: shown behind the password box once you start typing, as the real lock screen does.
static id blurredCopy(CGImageRef image) {
    if (!image) return nil;
    CIImage *in = [CIImage imageWithCGImage:image];
    CIFilter *blur = [CIFilter filterWithName:@"CIGaussianBlur"];
    [blur setValue:[in imageByClampingToExtent] forKey:kCIInputImageKey];
    [blur setValue:@(MAX(CGImageGetWidth(image), CGImageGetHeight(image)) / 70.0) forKey:kCIInputRadiusKey];
    static CIContext *context;
    if (!context) context = [CIContext contextWithOptions:nil];
    CGImageRef out = [context createCGImage:[blur.outputImage imageByCroppingToRect:in.extent] fromRect:in.extent];
    return out ? CFBridgingRelease(out) : nil;
}

static void setPicture(CALayer *sharp, CALayer *soft, CGImageRef image) {
    sharp.contents = (__bridge id)image;
    id blurred = blurredCopy(image);
    soft.contents = blurred;
}

static void updateClock(void);

static void showCover(void) {
    if (covers.count) return;
    NSScreen *main = NSScreen.mainScreen;
    blurs = [NSMutableArray array];
    typedSomething = NO;
    for (NSScreen *screen in NSScreen.screens) {
        Cover *w = [[Cover alloc] initWithContentRect:screen.frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        w.releasedWhenClosed = NO;
        w.level = CGShieldingWindowLevel();
        w.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
        w.backgroundColor = [NSColor colorWithWhite:0.08 alpha:1];
        w.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorFullScreenAuxiliary;
        [w setFrame:screen.frame display:NO];
        NSRect r = screen.frame;
        CGFloat W = r.size.width, H = r.size.height;
        NSView *content = w.contentView;
        content.wantsLayer = YES;

        // The picture (sharp, and a blurred copy on top that fades in once you type), then shading so text stays readable.
        BOOL moving;
        NSImage *picture = wallpaper(screen, &moving);
        CALayer *sharp = [CALayer layer], *soft = [CALayer layer];
        for (CALayer *l in @[ sharp, soft ]) {
            l.frame = NSMakeRect(0, 0, W, H);
            l.contentsGravity = kCAGravityResizeAspectFill;
            l.masksToBounds = YES;
            [content.layer addSublayer:l];
        }
        soft.opacity = 0;
        [blurs addObject:soft];
        if (picture) setPicture(sharp, soft, [picture CGImageForProposedRect:NULL context:nil hints:nil]);
        else if (moving) {
            // The last still at once (a fresh one can take seconds), then the fresh one, kept for next time.
            NSString *kept = home([NSString stringWithFormat:@"desktop-%u.png", [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue]]);
            NSImage *last = [[NSImage alloc] initWithContentsOfFile:kept];
            if (last) setPicture(sharp, soft, [last CGImageForProposedRect:NULL context:nil hints:nil]);
            snapshotDesktop(screen, ^(CGImageRef still) {
                setPicture(sharp, soft, still);
                NSData *png = [[[NSBitmapImageRep alloc] initWithCGImage:still] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                [png writeToFile:kept atomically:YES];
            });
        }
        CAGradientLayer *shade = [CAGradientLayer layer];
        shade.frame = NSMakeRect(0, 0, W, H);
        shade.colors = @[ (id)[NSColor colorWithWhite:0 alpha:0.38].CGColor, (id)[NSColor colorWithWhite:0 alpha:0.08].CGColor,
                          (id)[NSColor colorWithWhite:0 alpha:0.08].CGColor, (id)[NSColor colorWithWhite:0 alpha:0.42].CGColor ];
        shade.locations = @[ @0, @0.35, @0.6, @1 ];
        [content.layer addSublayer:shade];

        if (screen == main) {
            // The date over a big clock, at the top.
            CGFloat size = MIN(MAX(MIN(W, H) * 0.13, 84), 150);
            NSTextField *clock = label(@"", size, NSFontWeightSemibold, 1);
            clock.font = [NSFont fontWithDescriptor:[clock.font.fontDescriptor fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded] size:size] ?: clock.font;
            clock.textColor = [NSColor colorWithWhite:1 alpha:0.92];
            NSTextField *date = label(@"", 22, NSFontWeightSemibold, 1);
            date.textColor = [NSColor colorWithWhite:1 alpha:0.85];
            clockLabel = clock; dateLabel = date;
            updateClock();
            for (NSTextField *t in @[ clock, date ]) {
                NSShadow *glow = [[NSShadow alloc] init];
                glow.shadowColor = [NSColor colorWithWhite:0 alpha:0.25];
                glow.shadowBlurRadius = 12;
                t.shadow = glow;
            }
            CGFloat dateH = ceil(date.font.ascender - date.font.descender) + 4, clockH = ceil(clock.font.ascender - clock.font.descender) + 6;
            date.frame = NSMakeRect(0, H * 0.88 - dateH, W, dateH);
            clock.frame = NSMakeRect(0, H * 0.88 - dateH - clockH + size * 0.06, W, clockH);

            // Your picture and name, then the password box, near the bottom.
            CGFloat y = H * 0.11;
            hint = label(@"", 13, NSFontWeightMedium, 0.75);
            hint.frame = NSMakeRect((W - 300) / 2, y, 300, 18);
            CGFloat pw = 230, ph = 32;
            NSView *frost = [[NSView alloc] initWithFrame:NSMakeRect((W - pw) / 2, y + 26, pw, ph)];
            frost.wantsLayer = YES;
            frost.layer.cornerRadius = ph / 2;
            frost.layer.backgroundColor = [NSColor colorWithWhite:1 alpha:0.2].CGColor;
            frost.layer.borderWidth = 0.5;
            frost.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.3].CGColor;
            pill = frost;
            field = [[NSSecureTextField alloc] initWithFrame:NSMakeRect(14, (ph - 18) / 2, pw - 14 - 34, 18)];
            field.bezeled = NO; field.bordered = NO; field.drawsBackground = NO;
            field.focusRingType = NSFocusRingTypeNone;
            field.font = [NSFont systemFontOfSize:14];
            field.textColor = NSColor.whiteColor;
            field.placeholderAttributedString = [[NSAttributedString alloc] initWithString:@"Enter Password"
                attributes:@{ NSForegroundColorAttributeName: [NSColor colorWithWhite:1 alpha:0.55], NSFontAttributeName: [NSFont systemFontOfSize:14] }];
            field.delegate = typed;
            [frost addSubview:field];
            go = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"arrow.right.circle.fill" accessibilityDescription:@"Unlock"] target:typed action:@selector(go:)];
            go.bordered = NO;
            go.imageScaling = NSImageScaleProportionallyUpOrDown;
            go.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:20 weight:NSFontWeightRegular];
            go.contentTintColor = [NSColor colorWithWhite:1 alpha:0.85];
            go.frame = NSMakeRect(pw - 30, (ph - 24) / 2, 24, 24);
            go.hidden = YES;
            [frost addSubview:go];
            NSTextField *name = label(NSFullUserName(), 16, NSFontWeightSemibold, 1);
            center(name, r, y + 26 + ph + 12, W);
            CGFloat a = 72;
            NSView *face = avatar(a, NSUserName(), NSFullUserName());
            face.frame = NSMakeRect((W - a) / 2, y + 26 + ph + 12 + name.frame.size.height + 12, a, a);
            for (NSView *v in @[ face, name, frost, hint, clock, date ]) [content addSubview:v];
            faceView = face; nameLabel = name;
            if (accounts().count > 1) {
                switchButton = [NSButton buttonWithTitle:@"" image:[NSImage imageWithSystemSymbolName:@"person.2.circle.fill" accessibilityDescription:nil]
                    target:typed action:@selector(switchUser:)];
                switchButton.bordered = NO;
                switchButton.imagePosition = NSImageAbove;
                switchButton.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:26 weight:NSFontWeightRegular];
                switchButton.contentTintColor = [NSColor colorWithWhite:1 alpha:0.85];
                setSwitchTitle(@"Switch User");
                switchButton.frame = NSMakeRect((W - 120) / 2, MAX(20, y - 84), 120, 56);
                [content addSubview:switchButton];
            }
        }
        w.alphaValue = 0;
        [w orderFrontRegardless];
        [covers addObject:w];
    }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *c) {
        c.duration = 0.35;
        for (NSWindow *w in covers) w.animator.alphaValue = 1;
    }];
    NSApp.presentationOptions = NSApplicationPresentationHideDock | NSApplicationPresentationHideMenuBar |
        NSApplicationPresentationDisableProcessSwitching | NSApplicationPresentationDisableHideApplication |
        NSApplicationPresentationDisableForceQuit;
    [NSApp activateIgnoringOtherApps:YES];
    if (@available(macOS 14, *)) [NSApp activate];
    for (NSWindow *w in covers) if (field.window == w) { [w makeKeyAndOrderFront:nil]; [w makeFirstResponder:field]; }
    covering = YES;
    if (!testing) [@"" writeToFile:home(@"showing") atomically:NO encoding:NSUTF8StringEncoding error:nil]; // the test isn't what `lift` waits for
}

// Once something is typed: the picture softens and the arrow shows, as on the real lock screen.
static void updateTyping(void) {
    if (!field) return;
    BOOL some = field.stringValue.length > 0;
    go.hidden = !some;
    if (some && !typedSomething) {
        typedSomething = YES;
        [CATransaction begin];
        [CATransaction setAnimationDuration:0.4];
        for (CALayer *l in blurs) l.opacity = 1;
        [CATransaction commit];
    }
}

static void hideCover(void) {
    if (!covers.count) return;
    for (NSWindow *w in covers) [w orderOut:nil];
    [covers removeAllObjects];
    field = nil; hint = nil; clockLabel = nil; dateLabel = nil; pill = nil; go = nil; blurs = nil;
    faceView = nil; nameLabel = nil; switchButton = nil; picker = nil; who = nil;
    covering = NO;
    [NSFileManager.defaultManager removeItemAtPath:home(@"showing") error:nil];
    NSApp.presentationOptions = NSApplicationPresentationDefault;
    [NSApp hide:nil]; // the app you were in gets the keyboard back
}

// Something playing a video (or a presentation) keeps the display on: the real lock waits for it, so we do too.
static BOOL somethingPlaying(void) {
    CFDictionaryRef byPid = NULL;
    if (IOPMCopyAssertionsByProcess(&byPid) != kIOReturnSuccess || !byPid) return NO;
    NSDictionary *all = CFBridgingRelease(byPid);
    for (NSNumber *pid in all) {
        if (pid.intValue == getpid()) continue;
        for (NSDictionary *a in all[pid]) {
            NSString *type = a[@"AssertType"];
            if (([type isEqual:@"PreventUserIdleDisplaySleep"] || [type isEqual:@"NoDisplaySleepAssertion"]) && [a[@"AssertLevel"] intValue] > 0) return YES;
        }
    }
    return NO;
}

// Ten times a second (so a lift is quick): cover when the lid has closed or nobody has used the Mac for a while, unless Claude is working.
// The clock on the cover keeps time (a stuck one looks like a frozen picture).
static void updateClock(void) {
    static NSDateFormatter *time, *day;
    if (!time) {
        time = [[NSDateFormatter alloc] init];
        [time setLocalizedDateFormatFromTemplate:@"jmm"]; // 9:41, or 21:41 on a 24-hour Mac
        time.AMSymbol = @""; time.PMSymbol = @"";
        day = [[NSDateFormatter alloc] init];
        [day setLocalizedDateFormatFromTemplate:@"EEEEMMMMd"]; // Tuesday, December 1
    }
    NSDate *now = NSDate.date;
    if (clockLabel) clockLabel.stringValue = [[time stringFromDate:now] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    if (dateLabel) dateLabel.stringValue = [day stringFromDate:now];
}

static void tick(void) {
    // Closing the lid covers, unless a monitor is plugged in (clamshell mode: you're still using the Mac).
    // Unplugging the monitor with the lid closed covers too.
    static BOOL wasShut;
    BOOL shut = lidClosed() && !monitorPlugged();
    double idle = CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
    if ((shut && !wasShut) || (idle > IDLE && !lifted() && !somethingPlaying())) armed = YES;
    wasShut = shut;
    if (armed && !lifted()) showCover(); else hideCover();
}

// `cover lift N`: Claude is about to use the screen. If the cover was down, give it a moment to go before Claude looks.
static int lift(int seconds) {
    // As a Claude Code hook it gets the tool call on stdin. A Bash command lifts it only if it takes a picture of the screen.
    if (!isatty(STDIN_FILENO)) {
        NSData *in = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
        NSDictionary *call = in.length ? [NSJSONSerialization JSONObjectWithData:in options:0 error:nil] : nil;
        if ([call isKindOfClass:NSDictionary.class] && [call[@"tool_name"] isEqual:@"Bash"]) {
            id command = [call[@"tool_input"] isKindOfClass:NSDictionary.class] ? call[@"tool_input"][@"command"] : nil;
            if (![command isKindOfClass:NSString.class] || ![command containsString:@"screencapture"]) return 0;
        }
    }
    double now = NSDate.date.timeIntervalSince1970 * 1000;
    BOOL wasDown = !lifted();
    [NSFileManager.defaultManager createDirectoryAtPath:home(@"") withIntermediateDirectories:YES attributes:nil error:nil];
    [[NSString stringWithFormat:@"%.0f", now + seconds * 1000.0] writeToFile:home(@"lift-until") atomically:YES encoding:NSUTF8StringEncoding error:nil];
    int pid = [NSString stringWithContentsOfFile:home(@"pid") encoding:NSUTF8StringEncoding error:nil].intValue;
    // If it's covering the screen, wait until it's gone (it checks ten times a second), and a moment more for the screen to redraw.
    if (wasDown && pid > 0 && kill(pid, 0) == 0) {
        for (int i = 0; i < 30 && [NSFileManager.defaultManager fileExistsAtPath:home(@"showing")]; i++) usleep(100000);
        usleep(250000);
    }
    return 0;
}

// Right after a new build macOS can take a moment to apply the Accessibility OK: keep trying.
static void listenToKeys(void) {
    static BOOL said;
    tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault,
        CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp) | CGEventMaskBit(kCGEventFlagsChanged), keys, NULL);
    if (tap) {
        CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(NULL, tap, 0), kCFRunLoopCommonModes);
        if (said) NSLog(@"cover: keyboard listener on");
        return;
    }
    if (!said) NSLog(@"cover: no keyboard listener yet (allow it under Accessibility); keys may reach the app behind the cover. Trying again every 5 seconds");
    said = YES;
    if (!testing) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ listenToKeys(); });
}

int main(int argc, char **argv) {
    @autoreleasepool {
        NSString *mode = argc > 1 ? @(argv[1]) : @"";
        if ([mode isEqual:@"lift"]) return lift(argc > 2 && atoi(argv[2]) > 0 ? atoi(argv[2]) : 120);
        if (![mode isEqual:@"run"] && ![mode isEqual:@"test"]) { fprintf(stderr, "usage: cover run|test|lift [seconds]\n"); return 1; }
        testing = [mode isEqual:@"test"];
        [NSApplication sharedApplication];
        NSApp.activationPolicy = NSApplicationActivationPolicyAccessory;
        covers = [NSMutableArray array];
        typed = [[Typed alloc] init];

        // Ctrl+Option+Cmd+Shift+U: past it without the password, in case it's broken.
        [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *e) {
            NSEventModifierFlags all = NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand | NSEventModifierFlagShift;
            if ((e.modifierFlags & all) == all && e.keyCode == 32 /* U */) { letIn("the shortcut"); return nil; }
            if (testing && (e.modifierFlags & (NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand))) {
                printf("cover test: key %d with%s%s%s%s\n", e.keyCode, e.modifierFlags & NSEventModifierFlagControl ? " ctrl" : "", e.modifierFlags & NSEventModifierFlagOption ? " option" : "",
                    e.modifierFlags & NSEventModifierFlagCommand ? " cmd" : "", e.modifierFlags & NSEventModifierFlagShift ? " shift" : "");
                fflush(stdout);
            }
            NSEventModifierFlags fq = NSEventModifierFlagCommand | NSEventModifierFlagOption;
            if ((e.modifierFlags & fq) == fq && e.keyCode == 53) return nil; // Force Quit: swallowed
            return e;
        }];
        // If it stops responding while it covers an open screen, get out of the way. Timed on a clock that stops
        // while the Mac sleeps (a wall clock jumps at every wake), and never with the lid closed: quitting then
        // takes away the screen in software, and the Mac locks for real.
        [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical reason:@"lock screen"]; // no App Nap
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
            __block volatile uint64_t alive = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
            for (;;) {
                dispatch_async(dispatch_get_main_queue(), ^{ alive = clock_gettime_nsec_np(CLOCK_UPTIME_RAW); });
                sleep(5);
                if (clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - alive > 20 * NSEC_PER_SEC && covering && !lidClosed()) {
                    NSLog(@"cover: not responding, quitting"); exit(1);
                }
            }
        });
        // A screen added or taken away (the lid): cover them all again. Hiding the menu bar also sends this,
        // so only when the screens themselves changed.
        __block NSString *screensWere = nil;
        NSString *(^screensNow)(void) = ^{ NSMutableString *s = [NSMutableString string]; for (NSScreen *x in NSScreen.screens) [s appendString:NSStringFromRect(x.frame)]; return (NSString *)s; };
        screensWere = screensNow();
        [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:nil
            usingBlock:^(NSNotification *n) {
                NSString *now = screensNow();
                if ([now isEqual:screensWere]) return;
                screensWere = now;
                if (!covers.count) return;
                for (NSWindow *w in covers) [w orderOut:nil];
                [covers removeAllObjects];
                showCover();
            }];
        listenToKeys();
        // The clock keeps time; the picture softens and the arrow shows once something is typed.
        [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *t) { updateClock(); updateTyping(); }];

        if (testing) {
            armed = YES;
            showCover();
            if (argc > 2 && !strcmp(argv[2], "switch")) showPicker(); // `cover test switch`: with Switch User's picker open
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ printf("cover test: closed after 60 seconds\n"); exit(0); });
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
                printf("cover test: in front=%s, keyboard listener=%s\n", NSApp.isActive ? "yes" : "no", tap ? "yes" : "no");
                fflush(stdout);
            });
        } else {
            [NSFileManager.defaultManager createDirectoryAtPath:home(@"") withIntermediateDirectories:YES attributes:nil error:nil];
            [[NSString stringWithFormat:@"%d", getpid()] writeToFile:home(@"pid") atomically:YES encoding:NSUTF8StringEncoding error:nil];
            makeVirtualScreen();
            // The real lock comes with display sleep or the screen saver: keep the display awake instead.
            IOPMAssertionID awake;
            IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep, kIOPMAssertionLevelOn, CFSTR("Handoff cover"), &awake);
            armed = lidClosed() && !monitorPlugged();
            // A moving wallpaper needs Screen Recording for its still: ask now (it puts cover in that list), not while covering.
            BOOL moving;
            wallpaper(NSScreen.mainScreen, &moving);
            if (moving && !CGPreflightScreenCaptureAccess()) CGRequestScreenCaptureAccess();
            [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *t) { tick(); }];
        }
        [NSApp run];
    }
    return 0;
}
