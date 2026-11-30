# nix-gnome-extensions-lumiini

Nix flake packaging GNOME Shell extensions:

| Package | Upstream | Extension UUID |
| :--- | :--- | :--- |
| `auto-power-profile` | [dmy3k/auto-power-profile](https://github.com/dmy3k/auto-power-profile) | `auto-power-profile@dmy3k.github.io` |
| `better-gnome` | Vendored (`pkgs/better-gnome/src`) | `better-gnome@lumiini.github.io` |
| `compact-top-bar` | [metehan-arslan/gnome-compact-top-bar](https://github.com/metehan-arslan/gnome-compact-top-bar) | `gnome-compact-top-bar@metehan-arslan.github.io` |
| `gwclipb` | Vendored (`pkgs/gwclipb/src`) | `gwclipb@lumiini.github.io` |
| `gwsnap` | Vendored (`pkgs/gwsnap/src`) | `gwsnap@lumiini.github.io` |
| `hide-top-bar` | [tuxor1337/hidetopbar](https://gitlab.gnome.org/tuxor1337/hidetopbar) | `hidetopbar@mathieu.bidon.ca` |

## Build

```sh
nix flake check
nix build .#auto-power-profile
nix build .#better-gnome
nix build .#compact-top-bar
nix build .#gwclipb
nix build .#gwsnap
nix build .#hide-top-bar
```

## Usage in NixOS / Home Manager

Add this repository as a flake input:

```nix
nix-gnome-extensions = {
  url = "github:lumiininen/nix-gnome-extensions-lumiini";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

Apply `inputs.nix-gnome-extensions.overlays.default` in `nixpkgs.overlays` (or `import nixpkgs { overlays = [ ... ]; }`), then install in Home Manager:

```nix
programs.gnome-shell = {
  enable = true;
  extensions = [
    { package = pkgs.gnomeExtensions.auto-power-profile; }
    { package = pkgs.gnomeExtensions.better-gnome; }
    { package = pkgs.gnomeExtensions.compact-top-bar; }
    { package = pkgs.gnomeExtensions.gwclipb; }
    { package = pkgs.gnomeExtensions.gwsnap; }
    { package = pkgs.gnomeExtensions.hide-top-bar; }
  ];
};
```
