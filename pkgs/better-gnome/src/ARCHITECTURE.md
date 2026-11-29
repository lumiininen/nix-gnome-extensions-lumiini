# Better GNOME (GNOME 50) — Architecture & Design

Windows 10/11-style touchpad gesture ergonomics combined with a native **GNOME 50 (Adwaita Dark)** visual identity.

## 1. Gesture Mapping Matrix

| Touchpad Gesture | Context | Action | Controller Mechanism |
| :--- | :--- | :--- | :--- |
| **3 Fingers Left / Right** | Desktop | Opens the **2D Thumbnail App Switcher** and switches on finger release | `GestureController` captures `TOUCHPAD_SWIPE` (`event.get_gesture_phase()`) on `global.stage` once `\|dx\| >= \|dy\|` |
| **3 Fingers 2D Scrub (X & Y)** | While 3 fingers held | Moves a 2D virtual pointer uniformly across X, Y, diagonals, and circles | `AppSwitcherPopup.handleTouchpadScrub(dx, dy)` selects nearest card in 2D Euclidean distance |
| **3 Fingers Up** | Desktop / Overview | Configurable: **Overview** (restores Show Desktop first if minimized), **2D App Switcher**, **Show Desktop**, or **Disabled** | `GestureController` propagates to `Main.overview._swipeTracker` or runs the configured action |
| **3 Fingers Down** | Desktop / Overview | Configurable: **Show Desktop**, **Overview**, **2D App Switcher**, **Exit Overview Only**, or **Disabled** | Suppresses `Main.overview._swipeTracker` when needed and runs the configured action |
| **4 Fingers Left / Right** | Desktop & Overview | **Switches Workspaces** horizontally with 1:1 touchpad tracking | Suppresses workspace `TouchpadSwipeGesture` during 3-finger swipes and re-enables for 4+ fingers |
