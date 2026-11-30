// macOS only. Keeps a window on screen while the user swipes between desktops.
// Windows that merely join all desktops are hidden during the swipe animation;
// a window in its own "space" with an absolute level stays, as notch apps do.
// Uses private SkyLight functions, looked up at run time: if a macOS update
// removes them, addWindow returns false and the window behaves as before.
// Built by `npm run native:build` (N-API, so it loads in any Electron version).
#define NAPI_VERSION 8
#include <node_api.h>
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <stdbool.h>
#include <stdint.h>

typedef int32_t (*MainConnectionFn)(void);
typedef uint64_t (*SpaceCreateFn)(int32_t, int32_t, CFDictionaryRef);
typedef int32_t (*SpaceSetAbsoluteLevelFn)(int32_t, uint64_t, int32_t);
typedef int32_t (*ShowSpacesFn)(int32_t, CFArrayRef);
typedef void (*AddWindowsToSpacesFn)(int32_t, CFArrayRef, CFArrayRef);

// Tested 2026-11-30 on macOS 26: levels 100 and 1000 both stay during a swipe.
#define SPACE_LEVEL 100

static int32_t connection;
static uint64_t space;
static AddWindowsToSpacesFn addWindowsToSpaces;

static CFArrayRef singleNumberArray(int64_t value) {
    CFNumberRef number = CFNumberCreate(NULL, kCFNumberSInt64Type, &value);
    CFArrayRef array = CFArrayCreate(NULL, (const void **)&number, 1, &kCFTypeArrayCallBacks);
    CFRelease(number);
    return array;
}

// Creates the shared space once; false when SkyLight lacks a function.
static bool ensureSpace(void) {
    if (space) return true;
    void *sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY);
    if (!sky) return false;
    MainConnectionFn mainConnection = (MainConnectionFn)dlsym(sky, "CGSMainConnectionID");
    SpaceCreateFn spaceCreate = (SpaceCreateFn)dlsym(sky, "CGSSpaceCreate");
    SpaceSetAbsoluteLevelFn setLevel = (SpaceSetAbsoluteLevelFn)dlsym(sky, "CGSSpaceSetAbsoluteLevel");
    ShowSpacesFn showSpaces = (ShowSpacesFn)dlsym(sky, "CGSShowSpaces");
    addWindowsToSpaces = (AddWindowsToSpacesFn)dlsym(sky, "CGSAddWindowsToSpaces");
    if (!mainConnection || !spaceCreate || !setLevel || !showSpaces || !addWindowsToSpaces) return false;

    connection = mainConnection();
    space = spaceCreate(connection, 1, NULL);
    if (!space) return false;
    setLevel(connection, space, SPACE_LEVEL);
    CFArrayRef spaces = singleNumberArray((int64_t)space);
    showSpaces(connection, spaces);
    CFRelease(spaces);
    return true;
}

// addWindow(windowNumber: number): boolean
static napi_value AddWindow(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    int64_t windowNumber = 0;
    bool ok = napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == napi_ok && argc == 1 &&
              napi_get_value_int64(env, argv[0], &windowNumber) == napi_ok && windowNumber > 0 &&
              ensureSpace();
    if (ok) {
        CFArrayRef windows = singleNumberArray(windowNumber);
        CFArrayRef spaces = singleNumberArray((int64_t)space);
        addWindowsToSpaces(connection, windows, spaces);
        CFRelease(windows);
        CFRelease(spaces);
    }
    napi_value result;
    napi_get_boolean(env, ok, &result);
    return result;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "addWindow", NAPI_AUTO_LENGTH, AddWindow, NULL, &fn);
    napi_set_named_property(env, exports, "addWindow", fn);
    return exports;
}
