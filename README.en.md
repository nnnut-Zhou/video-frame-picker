# Video Frame Picker

[简体中文](README.md) · English

Pick useful frames from local video, draw boxes directly over a paused frame, and export **PNG images with LabelMe rectangle annotations**. Use it to turn aerial surveys, inspections, or other footage into a set of images for annotation. Your footage and projects stay on your computer.

**[Download the v0.21 Windows x64 release](https://github.com/nnnut-Zhou/video-frame-picker/releases/download/v0.21/video-frame-picker-v0.21-windows-x64.zip)** · [Release notes and SHA-256](https://github.com/nnnut-Zhou/video-frame-picker/releases/tag/v0.21)

![Fullscreen annotation with a rectangle on the paused frame and label and zoom controls in the corner](docs/images/fullscreen-annotation.webp)

*Actual v0.17 running in Electron on Linux with synthetic aerial imagery made for this demo. This is not a Windows screenshot. The current app interface is in Simplified Chinese.*

## Quick start

1. Download the **Windows 10/11 x64** release. **Extract the entire ZIP**, then run `VideoFramePicker/VideoFramePicker.exe`. No separate Python, Node.js, or browser installation is required. Do not move the executable out of its folder.
2. Click **Open folder (打开目录)** and choose a folder with videos. The app lists videos in subfolders too and restores an existing project for that folder if it can.
3. Press Space to pause and use `A` / `D` to find the right frame. Press `S` to capture it and enter annotation mode. Enter a label, drag a rectangle, and press `W` to finish. Capturing the same recognized frame opens the existing capture instead of adding a duplicate.
4. If you only need to resume later, wait for **Project saved (项目：已保存)** before closing. To hand the images off to a labeling or training workflow, choose **Save all as ZIP (全部保存为 ZIP)**.

This app is unsigned. Check the ZIP against the SHA-256 on the release page and follow your system's security policy. Windows automation verified that 120 unannotated frames were saved to disk. The native Save As dialog has not been tested on the user's PC.

## Controls

| Action | Key or control |
| --- | --- |
| Open a folder | `Ctrl+O` or **Open folder (打开目录)** |
| Play / pause | Space; typing in a text field is not intercepted |
| Step back / forward by one second | `A` / `D` or `←` / `→` |
| Capture and annotate in place / finish | `S` while paused / `W` |
| Toggle fullscreen | `F` |
| Open the left / right fullscreen drawer | `L` / `R`, or move to the corresponding edge; each drawer can be pinned |
| Zoom / pan while annotating | Scroll to zoom around the pointer; hold `Alt` and drag to pan |
| Resize a rectangle | Select the box, then drag a corner. The opposite corner stays fixed. Drag inside to move the entire box. |
| Delete one rectangle | Right-click that box and choose **Delete this annotation (删除此标注)**; the image and other boxes remain |

- **Fullscreen:** The timeline stays visible when paused and hides during annotation. While playing, move to the bottom edge to show it. Move the pointer over the timeline to widen it without resizing the video. Captures too close to distinguish appear as a numbered group; open the group and click a timestamp to jump to it. During playback, the bar retracts after you move the pointer away. Green ticks mark captures; gold ticks mark frames with boxes. Motion follows the system by default; choose Standard or Reduced under **Video list → Display → Motion (视频列表 → 界面显示 → 界面动效)**.
- **Batch capture:** In the normal window, choose an interval and a frame count. The first capture starts at the current position. Cancelling retains frames already captured. Use the frame list to reopen a capture, rename it, or remove it.
- **File management:** The folder icon beside a video reveals that file in Windows File Explorer. Closing a video or folder keeps the captures. Clearing captures requires confirmation and never changes the original videos.

![Immersive playback with the video list overlaid at the left and the timeline at the bottom](docs/images/fullscreen-playback.webp)

*Same Linux demo. The drawer overlays the video without resizing it.*

## Local projects and export

- **Projects:** The desktop app creates `video-frame-picker-project/project.sqlite3` inside the selected media folder. It autosaves captures, boxes, names, and playback position without copying or modifying the source videos. Reopen the **same media folder** to resume. Close the app before copying the whole project folder as a backup.
- **Missing originals:** Existing captures and boxes are still available to review, edit, and export. To resume picking frames, put the same video back at its original relative path. The app will not substitute a different file with the same name.
- **Export:** The ZIP contains PNGs at the decoded resolution. Annotated images get same-name LabelMe JSON files with coordinates in original image pixels; unannotated frames get only PNGs. Keep image/JSON pairs together when extracting, and use an empty destination for a fresh export. Autosave never creates a ZIP.

## Compatibility and limits

- An **H.264 MP4** is recommended. MP4 is a container; playback also depends on the video codec. Some input may require conversion with a trusted local tool. Seeking and interval capture are not guaranteed to be frame-accurate.
- The selection is capped at 240 images or about 256 MiB, and a frame cannot exceed 24 megapixels. The app supports rectangles, not polygons, segmentation masks, or automatic detection.
- A local disk is recommended. Network drives, cloud placeholders, and a native Windows ARM64 build have not been validated. The standalone HTML in this repository is available for offline preview, without desktop autosave or File Explorer integration.

## Build, report issues, and license

- To rebuild the Windows ZIP, see the [runtime and packaging notes (Chinese)](DESKTOP_RUNTIME_NOTICE.md) for the pinned Electron version, official ZIP checksum, and build command. Python is needed for packaging, not for running a downloaded build.
- Use [Issues](https://github.com/nnnut-Zhou/video-frame-picker/issues) to report a problem. Include the app version, OS, video codec, and steps to reproduce it. Use a synthetic or sanitized clip if one is needed; do not upload private footage or project databases.
- The project is licensed under the [Apache License 2.0](LICENSE). Electron and other bundled components remain subject to their own licenses. See the [runtime notices (Chinese)](DESKTOP_RUNTIME_NOTICE.md) for the notices included in the Windows ZIP.
