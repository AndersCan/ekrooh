# Breaking changes

Changes to a stored or wire format that a device or app on another version
can notice. Each entry names the version that first carries the change and
what the other side sees. The full notes are in [CHANGELOG.md](CHANGELOG.md).

## Unreleased

- **Sync wire v2.** Each connection starts with a room proof line (`v: 2`),
  and values are sent only after the peer's proof checks out. A device on
  0.7.0 or earlier still counts a device on this version as connected but
  receives none of its values. Each device prints "update @ekrooh/bare on
  both devices" when it receives a value from the other version.
