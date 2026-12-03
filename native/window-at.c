// macOS only. Names the app whose window sits under a screen point, so the
// read-along pop-out can remember a light or dark theme per app behind it.
// Reads only each window's owner name and bounds, never its title, so it needs
// no Screen Recording permission. Our own windows (any of this process's) are
// skipped, as are menu bar items, panels and other non-normal layers.
// Built by `npm run native:build` (N-API, so it loads in any Electron version).
#define NAPI_VERSION 8
#include <node_api.h>
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>
#include <stdlib.h>
#include <unistd.h>

// Windows smaller than this (points) are ignored: tooltips, drag images, etc.
#define MIN_SIZE 40

static bool numberValue(CFDictionaryRef dict, CFStringRef key, CFNumberType type, void *out) {
    CFNumberRef number = CFDictionaryGetValue(dict, key);
    return number && CFGetTypeID(number) == CFNumberGetTypeID() && CFNumberGetValue(number, type, out);
}

// The owner name of the frontmost normal window of another app containing the
// point, as a malloc'd UTF-8 string, or NULL.
static char *ownerAt(double x, double y) {
    CFArrayRef windows = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
    if (!windows) return NULL;
    char *result = NULL;
    pid_t self = getpid();
    CGPoint point = CGPointMake(x, y);
    CFIndex count = CFArrayGetCount(windows);
    for (CFIndex i = 0; i < count && !result; i++) {
        CFDictionaryRef window = CFArrayGetValueAtIndex(windows, i);
        int layer = -1, pid = 0;
        double alpha = 0;
        if (!numberValue(window, kCGWindowLayer, kCFNumberIntType, &layer) || layer != 0) continue;
        if (!numberValue(window, kCGWindowAlpha, kCFNumberDoubleType, &alpha) || alpha <= 0) continue;
        if (!numberValue(window, kCGWindowOwnerPID, kCFNumberIntType, &pid) || pid == self) continue;
        CFDictionaryRef boundsDict = CFDictionaryGetValue(window, kCGWindowBounds);
        CGRect bounds;
        if (!boundsDict || !CGRectMakeWithDictionaryRepresentation(boundsDict, &bounds)) continue;
        if (bounds.size.width < MIN_SIZE || bounds.size.height < MIN_SIZE) continue;
        if (!CGRectContainsPoint(bounds, point)) continue;
        CFStringRef name = CFDictionaryGetValue(window, kCGWindowOwnerName);
        if (!name || CFGetTypeID(name) != CFStringGetTypeID()) break;
        CFIndex size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(name), kCFStringEncodingUTF8) + 1;
        result = malloc(size);
        if (result && !CFStringGetCString(name, result, size, kCFStringEncodingUTF8)) {
            free(result);
            result = NULL;
        }
        break;
    }
    CFRelease(windows);
    return result;
}

// appAt(x: number, y: number): string | null
static napi_value AppAt(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    double x = 0, y = 0;
    char *name = NULL;
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == napi_ok && argc == 2 &&
        napi_get_value_double(env, argv[0], &x) == napi_ok &&
        napi_get_value_double(env, argv[1], &y) == napi_ok) {
        name = ownerAt(x, y);
    }
    napi_value result;
    if (!name || napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &result) != napi_ok) {
        napi_get_null(env, &result);
    }
    free(name);
    return result;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "appAt", NAPI_AUTO_LENGTH, AppAt, NULL, &fn);
    napi_set_named_property(env, exports, "appAt", fn);
    return exports;
}
