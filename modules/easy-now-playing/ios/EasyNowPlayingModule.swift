import AVFoundation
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
  private var keepAliveWanted = false
  private var keepAlivePlayer: AVAudioPlayer?
  private var volumeKeyTurnEnabled = false
  private var volumeObservation: NSKeyValueObservation?
  private var hiddenVolumeView: MPVolumeView?
  private var volumeAnchor: Float = 0.5
  private var ignoringVolumeReset = false
  private var lastVolumeTurnAt: TimeInterval = 0
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private var audioObservers: [NSObjectProtocol] = []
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

    Function("setKeepAlive") { (active: Bool) in
      DispatchQueue.main.async { [weak self] in
        self?.setKeepAliveOnMain(active)
      }
    }

    Function("clearNowPlaying") {
      DispatchQueue.main.async { [weak self] in
        self?.clearNowPlayingOnMain()
      }
    }

    Function("getBatteryInfo") { () -> [String: Any] in
      let readBattery: () -> [String: Any] = {
        let device = UIDevice.current
        if !device.isBatteryMonitoringEnabled {
          device.isBatteryMonitoringEnabled = true
        }
        let level = Double(device.batteryLevel)
        let state = device.batteryState
        let isCharging = state == .charging || state == .full
        return [
          "level": level,
          "isCharging": isCharging,
        ]
      }
      if Thread.isMainThread {
        return readBattery()
      }
      return DispatchQueue.main.sync(execute: readBattery)
    }

    Function("supportsViewControllerStatusBar") { () -> Bool in
      return (Bundle.main.object(forInfoDictionaryKey: "UIViewControllerBasedStatusBarAppearance") as? Bool) ?? false
    }

    Function("setVolumeKeyTurnEnabled") { (enabled: Bool) in
      DispatchQueue.main.async { [weak self] in
        self?.setVolumeKeyTurnOnMain(enabled)
      }
    }

    OnDestroy {
      DispatchQueue.main.async { [weak self] in
        self?.setVolumeKeyTurnOnMain(false)
        self?.clearNowPlayingOnMain()
      }
    }
  }

  private static func makeSilentWavData() -> Data {
    // 1 second of 8kHz 16-bit mono PCM all-zero samples (~16 KB in memory)
    let sampleRate: UInt32 = 8000
    let channels: UInt16 = 1
    let bitsPerSample: UInt16 = 16
    let dataSize: UInt32 = sampleRate * UInt32(channels) * UInt32(bitsPerSample / 8)
    let byteRate: UInt32 = dataSize
    let blockAlign: UInt16 = channels * (bitsPerSample / 8)
    let chunkSize: UInt32 = 36 + dataSize

    var data = Data(capacity: Int(44 + dataSize))
    func appendLE<T: FixedWidthInteger>(_ value: T) {
      var le = value.littleEndian
      withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }

    data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
    appendLE(chunkSize)
    data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"
    data.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
    appendLE(UInt32(16))
    appendLE(UInt16(1)) // PCM
    appendLE(channels)
    appendLE(sampleRate)
    appendLE(byteRate)
    appendLE(blockAlign)
    appendLE(bitsPerSample)
    data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
    appendLE(dataSize)
    data.append(Data(count: Int(dataSize)))
    return data
  }

  private func ensurePlaybackAudioSession() {
    let session = AVAudioSession.sharedInstance()
    do {
      if session.category != .playback {
        try session.setCategory(.playback, mode: .default)
      }
      try session.setActive(true)
    } catch {
      // Non-fatal: expo-audio or iOS may already own the session
    }
  }

  private func setKeepAliveOnMain(_ active: Bool) {
    keepAliveWanted = active
    if active {
      registerAudioObserversIfNeeded()
      ensurePlaybackAudioSession()
      if keepAlivePlayer == nil {
        do {
          let player = try AVAudioPlayer(data: Self.makeSilentWavData(), fileTypeHint: AVFileType.wav.rawValue)
          player.numberOfLoops = -1
          // All-zero PCM samples with tiny non-zero gain avoids CoreAudio zero-volume suspension shortcuts
          player.volume = 0.01
          player.prepareToPlay()
          keepAlivePlayer = player
        } catch {
          keepAlivePlayer = nil
        }
      }
      if let player = keepAlivePlayer, !player.isPlaying {
        player.play()
      }
    } else {
      keepAlivePlayer?.stop()
    }
  }

  private func registerAudioObserversIfNeeded() {
    guard audioObservers.isEmpty else { return }
    let nc = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()

    let intObs = nc.addObserver(
      forName: AVAudioSession.interruptionNotification,
      object: session,
      queue: .main
    ) { [weak self] notification in
      self?.handleAudioInterruption(notification)
    }
    audioObservers.append(intObs)

    let resetObs = nc.addObserver(
      forName: AVAudioSession.mediaServicesWereResetNotification,
      object: session,
      queue: .main
    ) { [weak self] _ in
      guard let self else { return }
      self.keepAlivePlayer?.stop()
      self.keepAlivePlayer = nil
      if self.keepAliveWanted {
        self.setKeepAliveOnMain(true)
      }
      if self.isActive || self.keepAliveWanted {
        self.sendEvent("onRemoteCommand", ["type": "mediaServicesReset"])
      }
    }
    audioObservers.append(resetObs)
  }

  private func unregisterAudioObservers() {
    let nc = NotificationCenter.default
    for obs in audioObservers {
      nc.removeObserver(obs)
    }
    audioObservers.removeAll()
  }

  private func handleAudioInterruption(_ notification: Notification) {
    guard let userInfo = notification.userInfo,
      let typeRaw = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
      return
    }
    switch type {
    case .began:
      keepAlivePlayer?.pause()
      if isActive || keepAliveWanted {
        sendEvent("onRemoteCommand", ["type": "interruptionBegan"])
      }
    case .ended:
      let optionsRaw = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      let options = AVAudioSession.InterruptionOptions(rawValue: optionsRaw)
      let shouldResume = options.contains(.shouldResume)
      if keepAliveWanted {
        ensurePlaybackAudioSession()
        keepAlivePlayer?.play()
      }
      if isActive || keepAliveWanted {
        sendEvent("onRemoteCommand", [
          "type": "interruptionEnded",
          "shouldResume": shouldResume,
        ])
      }
    @unknown default:
      break
    }
  }

  private func applyNowPlayingOnMain(_ payload: NowPlayingPayload) {
    if !isActive {
      isActive = true
      UIApplication.shared.beginReceivingRemoteControlEvents()
      registerRemoteCommands()
      registerAudioObserversIfNeeded()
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

  private func findActiveKeyWindow() -> UIWindow? {
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene,
            windowScene.activationState == .foregroundActive else {
        continue
      }
      if let key = windowScene.windows.first(where: { $0.isKeyWindow }) {
        return key
      }
      if let first = windowScene.windows.first {
        return first
      }
    }
    return nil
  }

  private func resetSystemVolumeToAnchor() {
    guard let volumeView = hiddenVolumeView,
          let slider = volumeView.subviews.first(where: { $0 is UISlider }) as? UISlider else {
      return
    }
    ignoringVolumeReset = true
    slider.setValue(volumeAnchor, animated: false)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
      self?.ignoringVolumeReset = false
    }
  }

  private func setVolumeKeyTurnOnMain(_ enabled: Bool) {
    if enabled == volumeKeyTurnEnabled {
      return
    }
    volumeKeyTurnEnabled = enabled
    if !enabled {
      volumeObservation?.invalidate()
      volumeObservation = nil
      hiddenVolumeView?.removeFromSuperview()
      hiddenVolumeView = nil
      ignoringVolumeReset = false
      return
    }

    let session = AVAudioSession.sharedInstance()
    do {
      try session.setActive(true)
    } catch {
      // Non-fatal
    }

    let currentVol = session.outputVolume
    // Clamp anchor away from 0.0 and 1.0 so both volume-up and volume-down always register deltas
    volumeAnchor = min(0.85, max(0.15, currentVol))

    if hiddenVolumeView == nil {
      let volView = MPVolumeView(frame: CGRect(x: -2000, y: -2000, width: 1, height: 1))
      volView.alpha = 0.01
      if let window = findActiveKeyWindow() {
        window.addSubview(volView)
      }
      hiddenVolumeView = volView
    }

    if abs(currentVol - volumeAnchor) > 0.02 {
      resetSystemVolumeToAnchor()
    }

    volumeObservation?.invalidate()
    volumeObservation = session.observe(\.outputVolume, options: [.new, .old]) { [weak self] _, change in
      DispatchQueue.main.async { [weak self] in
        guard let self, self.volumeKeyTurnEnabled, !self.ignoringVolumeReset else { return }
        let newVal = change.newValue ?? self.volumeAnchor
        let oldVal = change.oldValue ?? self.volumeAnchor
        let diff = newVal - oldVal
        if abs(diff) < 0.005 { return }

        let now = Date().timeIntervalSince1970
        if now - self.lastVolumeTurnAt >= 0.16 {
          self.lastVolumeTurnAt = now
          self.sendEvent("onRemoteCommand", ["type": diff > 0 ? "volumeUp" : "volumeDown"])
        }
        self.resetSystemVolumeToAnchor()
      }
    }
  }

  private func clearNowPlayingOnMain() {
    keepAliveWanted = false
    keepAlivePlayer?.stop()
    keepAlivePlayer = nil
    unregisterAudioObservers()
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
