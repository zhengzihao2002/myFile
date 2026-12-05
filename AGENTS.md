# myFile versioning

For each change published to `main`, update the app version in `package.json`
and `package-lock.json` together. Use the next patch version by default unless
the user specifies a different version. The build uses this version for the
macOS bundle and Settings → About.

Prefix the commit subject with the same version, for example
`v1.0.2: Fix the date review layout`. Keep the commit body descriptive.
