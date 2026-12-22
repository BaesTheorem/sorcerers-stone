# Harry Potter and the Sorcerer's Stone, in a browser tab

An unofficial browser port of the PC game from 2001.

**Play: https://baestheorem.github.io/sorcerers-stone/**

The site has no file of the game. You give the page a disc image of your own copy (an
.iso file, or a .bin, .img or .mdf file), and the page reads it on your device. The file
goes to no server. The game then runs in the tab on a changed build of
[SurrealEngine](https://github.com/dpjudas/SurrealEngine), compiled to WebAssembly.

## What you need

- Chrome or Edge 137, Firefox 153 or Safari 27, or a later version of one of them.
  These are the first versions with JSPI, which the engine needs. The tests ran in
  Chromium 148, in Firefox 162 and in a test build of WebKit.
- A keyboard and a mouse. The page has no touch controls.
- A disc image of the game. The tests used the US release.

The page keeps your saves in the browser. It can also keep a copy of the disc image
there (approximately 550 MB), and then the next visit needs no file. After the first
visit the page opens without a network.

## Changes from the original game

- You can save at any time: press F5, or open the book with Esc and click the Save Game
  gem.
- Enter skips one line of dialogue in a cutscene.
- The loading screen stays until a key or a click, for 10 seconds at most.
- Faults that show only at modern frame rates are corrected.

## About this repository

It holds the built site and no source. `licenses.txt` has the licenses of the engine,
the libraries, the fonts and the pictures. The changes to the engine are not part of
SurrealEngine, and its authors did not make or examine them.

## Not affiliated

This is a fan project. It has no connection to Warner Bros., Electronic Arts, KnowWonder
or J.K. Rowling, and none of them supports it. Harry Potter, its characters and its
names are trademarks of Warner Bros. Entertainment Inc.
