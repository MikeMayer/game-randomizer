# game-randomizer

A Node.js module for randomly selecting and launching retro games from your ROM collection. Supports multiple emulators including RetroArch, RALibretro, and BizHawk.

## Features

- 🎮 **Multi-Emulator Support**: Works with RetroArch, RALibretro, BizHawk, and more
- 🎲 **Smart Randomization**: Randomly selects games from configured ROM directories
- 🏷️ **Console Filtering**: Filter games by specific console/platform
- 📁 **Flexible ROM Scanning**: Uses glob patterns to find ROMs in nested directories
- ⚙️ **Configurable Commands**: Custom command line arguments per console
- 🔄 **Process Management**: Automatically closes running emulators before launching new games

## Installation

```bash
npm install game-randomizer
```

## Quick Start

1. **Create Configuration File**
   Copy `game-config_example.json` to `game-config.json` and update paths:

```json
{
    "emulators": [
        {
            "name": "RALibretro",
            "executable": "C:/Emulators/RALibretro/RALibretro.exe",
            "commandLineOptions": "",
            "consoleTags": ["nes", "snes", "genesis"]
        }
    ],
    "consoles": [
        {
            "name": "Super Nintendo",
            "romRoots": ["C:/ROMs/SNES/**/*.+(smc|sfc)"],
            "commandLineOptions": "--core snes9x_libretro --system 3 --game",
            "tags": ["snes"]
        }
    ]
}
```

2. **Use as Module**

```javascript
import { GameRandomizer } from 'game-randomizer'

const randomizer = new GameRandomizer()
await randomizer.scanForGames('game-config.json')

const randomGame = await randomizer.pickRandomGame()
if (randomGame) {
    await randomGame.emulator.run(randomGame.console, randomGame.game)
}
```

3. **Run Standalone**

```bash
RUN_GAME_RANDOMIZER_AT_LAUNCH=true node index.js
```

## Configuration

### Emulators
Define emulators with their executable paths and supported console tags:

```json
{
    "name": "RALibretro",
    "executable": "path/to/RALibretro.exe",
    "commandLineOptions": "",
    "consoleTags": ["nes", "snes", "genesis"]
}
```

### Consoles
Configure ROM directories and emulator-specific command line options:

```json
{
    "name": "Super Nintendo",
    "romRoots": ["path/to/snes/roms/**/*.+(smc|sfc)"],
    "commandLineOptions": "--core snes9x_libretro --system 3 --game",
    "tags": ["snes"],
    "excludeNames": ["MLB|NHL|Baseball", "LJN"]
}
```

The optional `excludeNames` array contains case-insensitive regular expressions.
A game is excluded during scanning if any pattern matches its name, without
the directory or file extension. Omit the array to include all matches.

### Glob Patterns
Use glob patterns to scan ROM directories:
- `**/*.smc` - All .smc files in subdirectories
- `**/*.+(smc|sfc)` - Multiple extensions
- `Retail Games/**/*.smc` - Specific subdirectory

## API Reference

### GameRandomizer

#### `constructor(config?, options?)`
Create a new randomizer instance. Pass `{ cachePath }` to override the default
disk cache location (or `{ cachePath: null }` to keep caching in memory only).

#### `async scanForGames(configPath?, options?)`
Scan ROM directories based on configuration file. The scanned index is
automatically persisted to a `.cache.json` file alongside the configuration
file (or to `cachePath` if configured in the JSON file or `options`) and reused
on subsequent scans unless a console's `romRoots` or `excludeNames` change.

Pass `{ expungeCache: true }` to discard the cached index and rescan from
scratch:

```javascript
await randomizer.scanForGames('game-config.json', { expungeCache: true })
```

#### `async expungeCache(cachePath?)`
Clear the in-memory game index and delete the persisted cache file so the next
call to `scanForGames()` rebuilds the index from the filesystem.

```javascript
await randomizer.expungeCache()
await randomizer.scanForGames('game-config.json')
```

#### `searchGames(query)`
Return all matching `Game` objects across the scanned consoles. Each word in
the query must appear somewhere in the game name, ignoring case, directories
and file extensions. A blank query or an empty index returns `[]`.

```javascript
await randomizer.scanForGames('game-config.json')
const matches = randomizer.searchGames('super mario 3') // includes Super Mario Bros. 3
```

#### `async pickRandomGame(options?)`
Randomly select a game from consoles with games. Returns `undefined` if no
eligible console, game or compatible emulator is found.

### GameRandomizerOptions

#### `constructor(consoleTag?)`
Pass a single tag, a comma-separated list with optional braces, or an array of tags.

## Console Filtering

For a command like `!randomgame {snes,nes,gb,n64,genesis}`, pass the part after
the command to `pickRandomGame()`. A console qualifies if any of its tags matches
any requested tag. Matching ignores case and surrounding whitespace.

```javascript
import { GameRandomizerOptions } from 'game-randomizer'

const options = new GameRandomizerOptions('snes')
const snesGame = await randomizer.pickRandomGame(options)

await randomizer.pickRandomGame({ consoleTag: 'snes' })
await randomizer.pickRandomGame('{snes,nes,gb,n64,genesis}')
await randomizer.pickRandomGame('snes,nes')
await randomizer.pickRandomGame({ consoleTags: ['SNES', 'nes'] })
```

Both `consoleTag` and `consoleTags` accept the same inputs as the constructor.
If you supply both, their tags are combined. Empty lists, `{}` and blank
strings apply no filter.

## Supported Emulators

- **RALibretro**: RetroAchievements-enabled RetroArch
- **RetroArch**: Multi-system emulator
- **BizHawk**: Multi-system emulator with tool-assisted speedrun features
- **Custom**: Any emulator with command line support

## Development

```bash
git clone https://github.com/MikeMayer/game-randomizer.git
cd game-randomizer
npm install
npm test
```

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests if applicable
5. Run `npm test` and `npm run lint`
6. Submit a pull request

## License

This project is licensed under the Unlicense - see the [LICENSE](LICENSE) file for details.

## Related Projects

- [mayer-robo](https://github.com/MikeMayer/mayer-robo) - Twitch bot that uses game-randomizer for `!rg` commands
