import ExpoModulesCore
import Foundation
import MediaPlayer
import UIKit

struct NowPlayingPayload: Record {
  @Field var title: String = ""
  @Field var artist: String = ""
  @Field var albumTitle: String = ""
  @Field var artworkUrl: String? = nil
  @Field var durationSeconds: Double = 0
  @Field var elapsedSeconds: Double = 0
  @Field var isPlaying: Bool = false
  @Field var hasPrevious: Bool = false
  @Field var hasNext: Bool = false
}

public final class EasyNowPlayingModule: Module {
  private var isActive = false
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private var cachedArtworkUrl: String?
  private var cachedArtwork: MPMediaItemArtwork?
  private var artworkTask: URLSessionDataTask?

  public func definition() -> ModuleDefinition {
    Name("EasyNowPlaying")

    Events("onRemoteCommand")

    Function("updateNowPlaying") { (payload: NowPlayingPayload) in
      DispatchQueue.main.async { [weak self] in
        self?.applyNowPlayingOnMain(payload)
      }
    }

    Function("clearNowPlaying") {
      DispatchQueue.main.async { [weak self] in
        self?.clearNowPlayingOnMain()
      }
    }

    OnDestroy {
      DispatchQueue.main.async { [weak self] in
        self?.clearNowPlayingOnMain()
      }
    }
  }

  private func applyNowPlayingOnMain(_ payload: NowPlayingPayload) {
    if !isActive {
      isActive = true
      UIApplication.shared.beginReceivingRemoteControlEvents()
      registerRemoteCommands()
    }

    let center = MPRemoteCommandCenter.shared()
    center.playCommand.isEnabled = true
    center.pauseCommand.isEnabled = true
    center.togglePlayPauseCommand.isEnabled = true
    center.changePlaybackPositionCommand.isEnabled = payload.durationSeconds > 0
    center.previousTrackCommand.isEnabled = payload.hasPrevious
    center.nextTrackCommand.isEnabled = payload.hasNext
    center.skipForwardCommand.isEnabled = false
    center.skipBackwardCommand.isEnabled = false

    let safeDuration = max(1.0, payload.durationSeconds)
    let safeElapsed = max(0.0, min(safeDuration, payload.elapsedSeconds))

    var info: [String: Any] = [
      MPMediaItemPropertyTitle: payload.title,
      MPMediaItemPropertyArtist: payload.artist,
      MPMediaItemPropertyAlbumTitle: payload.albumTitle,
      MPMediaItemPropertyPlaybackDuration: safeDuration,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: safeElapsed,
      MPNowPlayingInfoPropertyPlaybackRate: payload.isPlaying ? 1.0 : 0.0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
      MPNowPlayingInfoPropertyIsLiveStream: false,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
    ]

    let urlString = payload.artworkUrl?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !urlString.isEmpty {
      if cachedArtworkUrl == urlString, let cached = cachedArtwork {
        info[MPMediaItemPropertyArtwork] = cached
      } else if cachedArtworkUrl != urlString {
        fetchArtwork(urlString: urlString)
      }
    } else {
      artworkTask?.cancel()
      artworkTask = nil
      cachedArtworkUrl = nil
      cachedArtwork = nil
    }

    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }

  private func fetchArtwork(urlString: String) {
    artworkTask?.cancel()
    artworkTask = nil
    cachedArtworkUrl = urlString
    cachedArtwork = nil

    guard let url = URL(string: urlString) else { return }
    var req = URLRequest(url: url)
    req.timeoutInterval = 8

    let task = URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
      guard let data, let image = UIImage(data: data) else { return }
      let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.isActive, self.cachedArtworkUrl == urlString else { return }
        self.cachedArtwork = artwork
        var current = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        current[MPMediaItemPropertyArtwork] = artwork
        MPNowPlayingInfoCenter.default().nowPlayingInfo = current
      }
    }
    artworkTask = task
    task.resume()
  }

  private func registerRemoteCommands() {
    unregisterRemoteCommands()
    let center = MPRemoteCommandCenter.shared()

    let playTarget = center.playCommand.addTarget { [weak self] _ in
      self?.sendEvent("onRemoteCommand", ["type": "play"])
      return .success
    }
    commandTargets.append((center.playCommand, playTarget))

    let pauseTarget = center.pauseCommand.addTarget { [weak self] _ in
      self?.sendEvent("onRemoteCommand", ["type": "pause"])
      return .success
    }
    commandTargets.append((center.pauseCommand, pauseTarget))

    let toggleTarget = center.togglePlayPauseCommand.addTarget { [weak self] _ in
      self?.sendEvent("onRemoteCommand", ["type": "togglePlayPause"])
      return .success
    }
    commandTargets.append((center.togglePlayPauseCommand, toggleTarget))

    let nextTarget = center.nextTrackCommand.addTarget { [weak self] _ in
      self?.sendEvent("onRemoteCommand", ["type": "nextTrack"])
      return .success
    }
    commandTargets.append((center.nextTrackCommand, nextTarget))

    let prevTarget = center.previousTrackCommand.addTarget { [weak self] _ in
      self?.sendEvent("onRemoteCommand", ["type": "previousTrack"])
      return .success
    }
    commandTargets.append((center.previousTrackCommand, prevTarget))

    let seekTarget = center.changePlaybackPositionCommand.addTarget { [weak self] event in
      guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
        return .commandFailed
      }
      // Update displayed elapsed time immediately so scrubber thumb feels instant
      if var current = MPNowPlayingInfoCenter.default().nowPlayingInfo {
        current[MPNowPlayingInfoPropertyElapsedPlaybackTime] = posEvent.positionTime
        MPNowPlayingInfoCenter.default().nowPlayingInfo = current
      }
      self?.sendEvent("onRemoteCommand", [
        "type": "seek",
        "positionSeconds": posEvent.positionTime,
      ])
      return .success
    }
    commandTargets.append((center.changePlaybackPositionCommand, seekTarget))
  }

  private func unregisterRemoteCommands() {
    for (command, target) in commandTargets {
      command.removeTarget(target)
      command.isEnabled = false
    }
    commandTargets.removeAll()
  }

  private func clearNowPlayingOnMain() {
    artworkTask?.cancel()
    artworkTask = nil
    cachedArtworkUrl = nil
    cachedArtwork = nil
    unregisterRemoteCommands()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    if isActive {
      isActive = false
      UIApplication.shared.endReceivingRemoteControlEvents()
    }
  }
}
