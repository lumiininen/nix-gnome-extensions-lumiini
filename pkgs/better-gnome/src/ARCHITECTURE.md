# Better GNOME (GNOME 50) — Architecture & Design

Windows 10/11-style touchpad gesture ergonomics combined with a native **GNOME 50 (Adwaita Dark)** visual identity.

## 1. Gesture Mapping Matrix

| Touchpad Gesture | Context | Action | Controller Mechanism |
| :--- | :--- | :--- | :--- |
| **3 Fingers Left / Right** | Desktop | Opens the **2D Thumbnail App Switcher** and switches on finger release | `GestureController` captures `TOUCHPAD_SWIPE` (`event.get_gesture_phase()`) on `global.stage` once `\|dx\| >= \|dy\|` |
| **3 Fingers 2D Scrub (X & Y)** | While 3 fingers held | Navigates & scrolls the 2D multi-row window grid with axis-dominant damping | `AppSwitcherPopup.handleTouchpadScrub(dx, dy)` steps selection & keeps active card visible |
| **3 Fingers Up** | Desktop (after Show Desktop) | **Restores minimized windows** | `WindowManager.restoreShowDesktop()` unminimizes tracked windows and focuses top window |
| **3 Fingers Up** | Desktop / Overview | Opens **GNOME Overview** (Task View) -> **App Grid** | Propagates to GNOME's native `Main.overview._swipeTracker` (`3` fingers) |
| **3 Fingers Down** | App Grid / Overview | Steps back: **App Grid -> Overview -> Desktop** | Propagates to GNOME's native `Main.overview._swipeTracker` |
| **3 Fingers Down** | Desktop | **Show Desktop** (minimizes all windows, configurable to Overview) | Suppresses `Main.overview._swipeTracker` and triggers `toggleShowDesktop()` / `Main.overview.show()` |
| **4 Fingers Left / Right** | Desktop & Overview | **Switches Workspaces** horizontally with 1:1 touchpad tracking | Suppresses workspace `TouchpadSwipeGesture` during 3-finger swipes and re-enables for 4+ fingers |
