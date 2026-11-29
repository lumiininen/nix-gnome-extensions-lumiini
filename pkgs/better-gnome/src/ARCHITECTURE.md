# Better GNOME (GNOME 50) — Architecture & Design

Windows 11-inspired touchpad gesture ergonomics combined with a native **GNOME 50 (Adwaita Dark)** visual identity.

## 1. Gesture Mapping Matrix

| Touchpad Gesture | Context | Action | Controller Mechanism |
| :--- | :--- | :--- | :--- |
| **3 Fingers Left / Right** | Desktop | Opens the **2D Thumbnail App Switcher** | `GestureController` captures `TOUCHPAD_SWIPE` (`event.get_gesture_phase()`) on `global.stage` once `\|dx\| >= \|dy\|` |
| **3 Fingers 2D Scrub (X & Y)** | While 3 fingers held OR while Switcher open | Navigates & scrolls the 2D multi-row window grid **both horizontally and vertically** | `AppSwitcherPopup.handleTouchpadScrub(dx, dy)` steps selection & pans the 2D viewport |
| **3 Fingers Up** | Desktop / Overview | Opens **GNOME Overview** (workspace thumbnails + current workspace windows) -> **App Grid** | Propagates to GNOME's native `Main.overview._swipeTracker` (`3` fingers) |
| **3 Fingers Down** | App Grid / Overview | Steps back: **App Grid -> Overview -> Desktop** | Propagates to GNOME's native `Main.overview._swipeTracker` |
| **3 Fingers Down** | Desktop | Opens **GNOME Overview** *(or Show Desktop, configurable)* | Suppresses `Main.overview._swipeTracker` and triggers `Main.overview.show()` / `toggleShowDesktop()` |
| **4 Fingers Left / Right** | Desktop & Overview | **Switches Workspaces** horizontally with 1:1 touchpad tracking | Suppresses workspace `TouchpadSwipeGesture` during 3-finger swipes and re-enables for 4+ fingers |

## 2. Module Breakdown

- **`extension.js`**: Lifecycle entry point (`enable()` / `disable()`), instantiating and tearing down settings, `WindowManager`, `AppSwitcherPopup`, and `GestureController`.
- **`src/gestureController.js`**: Uses GNOME 50 / Clutter 18 `event.get_gesture_phase()` on `global.stage` (`captured-event::touchpad`), suppresses workspace `TouchpadSwipeGesture` instances on 3-finger gestures so only 4+ fingers switch workspaces, prevents `Main.overview._swipeTracker` from entering `SCROLLING` on 3-finger downward desktop actions, and optionally binds `Alt+Tab` with modifier-release activation.
- **`src/appSwitcherPopup.js`**: Floating GNOME 50 Adwaita Dark OSD container (`bg-switcher-container`) with a `Clutter.FixedLayout` clipped 2D viewport, horizontal/vertical scrollbars, hover-suppression on open/scroll, `unmanaged` window cleanup, and `Shell.ActionMode.NONE` modal grab.
- **`src/windowCard.js`**: Window preview card with `[App Icon] [Title] [Close Button]` header, `Pango.EllipsizeMode.END` truncation, live `Clutter.Clone` of `Meta.WindowActor` with safe destroy cleanup, and `-st-accent-color` selection border.
- **`src/windowManager.js`**: Retrieves MRU-ordered normal/dialog windows via `global.display.get_tab_list(Meta.TabList.NORMAL, ...)`, safely activates windows (including sticky all-workspace windows), closes windows, and toggles Show Desktop.
- **`prefs.js`**: Libadwaita (`Adw`) preferences window for GNOME 50.
