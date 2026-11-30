# Trackline for iPhone

On iPhone, say **“Hey Siri, open Trackline”** after installing the iOS app. Trackline starts the conversation when the parent profile is unlocked. To start another conversation while the app is already open, say **“Hey Siri, talk to Trackline.”**

- **“Add a calendar activity.”** Trackline asks for the title, family member, day and start time it still needs. Once the details are clear, it saves the activity and reads it back.
- **“Tell me today’s tasks.”** Trackline reads the family’s unfinished tasks for the Melbourne date. Say **“Tell me my tasks today”** or use a family member’s name to narrow the list.
- **“Stop.”** Trackline ends the conversation. Silence and leaving the app also stop listening.

The iPhone app opens the Trackline website at its production URL. Use a deployment with the assistant endpoints and the existing OpenAI API key and daily quota migration. The iPhone prompts for microphone permission the first time. On a fresh load the Trackline profile still uses its existing PIN or password unlock.

## Build for local testing

Generate and open the project on a Mac with Xcode and XcodeGen installed.

```sh
cd ios
xcodegen generate
open Trackline.xcodeproj
```

For a physical iPhone test, choose a signing team for the Trackline target and run on that device. The GitHub workflow builds the unsigned simulator app.
