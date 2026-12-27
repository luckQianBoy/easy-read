import ExpoModulesCore
import UIKit

enum CurlPageSlot {
  case prev
  case current
  case next
}

struct CurlPageContent: Equatable {
  var title: String = ""
  var lines: [String] = []
  var showTitle: Bool = false
  var highlightIsTitle: Bool = false
  var highlightBlockIndex: Int = -1
  var highlightStart: Int = 0
  var highlightEnd: Int = 0
  var paragraphPlayIndexes: [Int] = []
}

struct CurlStyleConfig: Equatable {
  var backgroundColor: UIColor = UIColor(red: 0.957, green: 0.925, blue: 0.847, alpha: 1.0)
  var textColor: UIColor = UIColor(red: 0.231, green: 0.184, blue: 0.137, alpha: 1.0)
  var highlightColor: UIColor = UIColor(red: 0.906, green: 0.831, blue: 0.675, alpha: 1.0)
  var fontSize: CGFloat = 18
  var lineHeight: CGFloat = 1.8
  var horizontalPadding: CGFloat = 20
  var fontFamily: String = ""
}

private final class CurlPageViewController: UIViewController {
  let slot: CurlPageSlot
  var onSpeakParagraph: ((Int) -> Void)?
  private var content: CurlPageContent
  private var style: CurlStyleConfig
  private var paragraphOffsets: [Int: Int] = [:]
  private var paragraphButtons: [Int: CurlParagraphButton] = [:]

  private let textView: UITextView = {
    let tv = UITextView()
    tv.isEditable = false
    tv.isSelectable = false
    tv.isScrollEnabled = false
    tv.backgroundColor = .clear
    tv.textContainerInset = .zero
    tv.textContainer.lineFragmentPadding = 0
    tv.translatesAutoresizingMaskIntoConstraints = false
    return tv
  }()

  init(slot: CurlPageSlot, content: CurlPageContent, style: CurlStyleConfig) {
    self.slot = slot
    self.content = content
    self.style = style
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = style.backgroundColor
    view.addSubview(textView)

    NSLayoutConstraint.activate([
      textView.topAnchor.constraint(equalTo: view.topAnchor, constant: 6),
      textView.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: style.horizontalPadding),
      textView.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -style.horizontalPadding),
      textView.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -4),
    ])

    textView.attributedText = buildAttributedText()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    layoutParagraphButtons()
  }

  func speakParagraph(at point: CGPoint) -> Bool {
    guard let onSpeakParagraph,
          let match = paragraphButtons.first(where: { _, button in
            !button.isHidden && button.frame.contains(point)
          }) else { return false }
    onSpeakParagraph(match.key)
    return true
  }

  func updateInPlace(content: CurlPageContent, style: CurlStyleConfig) {
    self.content = content
    self.style = style
    view.backgroundColor = style.backgroundColor
    textView.attributedText = buildAttributedText()
    view.setNeedsLayout()
  }

  private func resolveFont(size: CGFloat, weight: UIFont.Weight) -> UIFont {
    let family = style.fontFamily.trimmingCharacters(in: .whitespacesAndNewlines)
    if !family.isEmpty {
      if weight == .bold {
        let desc = UIFontDescriptor(fontAttributes: [
          .family: family,
          .traits: [UIFontDescriptor.TraitKey.weight: UIFont.Weight.bold],
        ])
        let boldFont = UIFont(descriptor: desc, size: size)
        if boldFont.familyName.lowercased().contains(family.lowercased()) || boldFont.fontName.lowercased().contains(family.lowercased()) {
          return boldFont
        }
      }
      if let named = UIFont(name: family, size: size) {
        return named
      }
      let desc = UIFontDescriptor(fontAttributes: [.family: family])
      let candidate = UIFont(descriptor: desc, size: size)
      if candidate.familyName != UIFont.systemFont(ofSize: size).familyName {
        return candidate
      }
    }
    return UIFont.systemFont(ofSize: size, weight: weight)
  }

  private func buildAttributedText() -> NSAttributedString {
    paragraphOffsets.removeAll(keepingCapacity: true)
    let result = NSMutableAttributedString()

    if content.showTitle && !content.title.isEmpty {
      let titleFont = resolveFont(size: style.fontSize + 5, weight: .bold)
      let titlePara = NSMutableParagraphStyle()
      titlePara.minimumLineHeight = round((style.fontSize + 5) * 1.4)
      titlePara.paragraphSpacing = 16
      let titleAttrStart = result.length
      result.append(
        NSAttributedString(
          string: content.title + "\n",
          attributes: [
            .font: titleFont,
            .foregroundColor: style.textColor,
            .paragraphStyle: titlePara,
            .kern: 0.3,
          ]
        )
      )
      if content.highlightIsTitle {
        let titleUtf16Len = content.title.utf16.count
        if titleUtf16Len > 0 {
          result.addAttribute(
            .backgroundColor,
            value: style.highlightColor,
            range: NSRange(location: titleAttrStart, length: titleUtf16Len)
          )
        }
      }
    }

    let bodyFont = resolveFont(size: style.fontSize, weight: .regular)
    let linePx = round(style.fontSize * style.lineHeight)

    let bodyPara = NSMutableParagraphStyle()
    bodyPara.minimumLineHeight = linePx
    bodyPara.maximumLineHeight = linePx

    let spacerPara = NSMutableParagraphStyle()
    let spacerHeight = max(4, round(linePx * 0.45))
    spacerPara.minimumLineHeight = spacerHeight
    spacerPara.maximumLineHeight = spacerHeight

    var currentBlockIndex = 0
    var blockCharCursor = 0

    for (idx, line) in content.lines.enumerated() {
      let isLast = idx == content.lines.count - 1
      let suffix = isLast ? "" : "\n"
      if line.isEmpty {
        currentBlockIndex += 1
        blockCharCursor = 0
        result.append(
          NSAttributedString(
            string: " " + suffix,
            attributes: [
              .font: UIFont.systemFont(ofSize: 1),
              .foregroundColor: UIColor.clear,
              .paragraphStyle: spacerPara,
            ]
          )
        )
      } else {
        let lineAttrStart = result.length
        if blockCharCursor == 0, currentBlockIndex < content.paragraphPlayIndexes.count {
          let paraIndex = content.paragraphPlayIndexes[currentBlockIndex]
          if paraIndex >= 0 {
            paragraphOffsets[paraIndex] = lineAttrStart
          }
        }
        result.append(
          NSAttributedString(
            string: line + suffix,
            attributes: [
              .font: bodyFont,
              .foregroundColor: style.textColor,
              .paragraphStyle: bodyPara,
              .kern: 0.3,
            ]
          )
        )
        let lineLen = line.utf16.count
        if !content.highlightIsTitle &&
          content.highlightBlockIndex == currentBlockIndex &&
          content.highlightEnd > content.highlightStart
        {
          let ovStart = max(content.highlightStart, blockCharCursor)
          let ovEnd = min(content.highlightEnd, blockCharCursor + lineLen)
          if ovEnd > ovStart {
            result.addAttribute(
              .backgroundColor,
              value: style.highlightColor,
              range: NSRange(location: lineAttrStart + (ovStart - blockCharCursor), length: ovEnd - ovStart)
            )
          }
        }
        blockCharCursor += lineLen
      }
    }

    return result
  }

  private func layoutParagraphButtons() {
    for paraIndex in Array(paragraphButtons.keys) where paragraphOffsets[paraIndex] == nil {
      paragraphButtons.removeValue(forKey: paraIndex)?.removeFromSuperview()
    }
    let fontSize = style.fontSize
    let lineHeight = round(fontSize * style.lineHeight)
    let indentEnd = textView.frame.minX + fontSize * 2
    let left = max(0, indentEnd - max(44, fontSize * 2))
    for (paraIndex, offset) in paragraphOffsets.sorted(by: { $0.value < $1.value }) {
      guard let start = textView.position(from: textView.beginningOfDocument, offset: offset),
            let end = textView.position(from: start, offset: 1),
            let range = textView.textRange(from: start, to: end) else {
        paragraphButtons[paraIndex]?.isHidden = true
        continue
      }
      let firstLine = textView.convert(textView.firstRect(for: range), to: view)
      guard !firstLine.isNull, firstLine.height > 0, firstLine.midY.isFinite,
            firstLine.midY < textView.frame.maxY else {
        paragraphButtons[paraIndex]?.isHidden = true
        continue
      }

      let button: CurlParagraphButton
      if let existing = paragraphButtons[paraIndex] {
        button = existing
      } else {
        button = CurlParagraphButton(paraIndex: paraIndex) { [weak self] index in
          self?.onSpeakParagraph?(index)
        }
        paragraphButtons[paraIndex] = button
        view.addSubview(button)
      }
      let isActive = content.highlightBlockIndex >= 0 &&
        content.highlightBlockIndex < content.paragraphPlayIndexes.count &&
        content.paragraphPlayIndexes[content.highlightBlockIndex] == paraIndex
      button.isHidden = false
      button.frame = CGRect(
        x: left,
        y: firstLine.midY - lineHeight / 2,
        width: indentEnd - left,
        height: lineHeight
      )
      button.updateBadge(fontSize: fontSize, style: style, isActive: isActive)
    }
  }
}

private final class CurlParagraphButton: UIButton {
  private let badge = UIImageView()

  init(paraIndex: Int, onPress: @escaping (Int) -> Void) {
    super.init(frame: .zero)
    accessibilityLabel = "从第 \(paraIndex + 1) 段开始听"
    isAccessibilityElement = true
    badge.contentMode = .center
    badge.isUserInteractionEnabled = false
    badge.layer.borderWidth = 1 / max(1, traitCollection.displayScale)
    addSubview(badge)
    addAction(UIAction { _ in onPress(paraIndex) }, for: .touchUpInside)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func updateBadge(fontSize: CGFloat, style: CurlStyleConfig, isActive: Bool) {
    let height = fontSize * 0.75
    badge.frame = CGRect(
      x: bounds.width - fontSize * 1.55,
      y: (bounds.height - height) / 2,
      width: fontSize * 1.1,
      height: height
    )
    badge.image = UIImage(
      systemName: "play.fill",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: max(6, fontSize * 0.41))
    )
    badge.layer.cornerRadius = height / 2
    badge.layer.borderColor = style.textColor.withAlphaComponent(isActive ? 0.65 : 0.26).cgColor
    badge.tintColor = style.textColor.withAlphaComponent(isActive ? 1 : 0.65)
    badge.backgroundColor = isActive ? style.highlightColor : .clear
    accessibilityTraits = isActive ? [.button, .selected] : .button
  }
}

public final class EasyPageCurlView: ExpoView,
  UIPageViewControllerDataSource,
  UIPageViewControllerDelegate,
  UIGestureRecognizerDelegate
{
  let onTurnNext = EventDispatcher()
  let onTurnPrev = EventDispatcher()
  let onToggleHud = EventDispatcher()
  let onSpeakParagraph = EventDispatcher()

  var currentData = CurlPageContent()
  var prevData = CurlPageContent()
  var nextData = CurlPageContent()
  var hasPrev = false
  var hasNext = false
  var hudOpen = false

  private var styleConfig = CurlStyleConfig()
  private var currentPageKey = ""
  private var lastRenderedKey = ""
  private var lastRenderedContent = CurlPageContent()
  private var lastRenderedStyle = CurlStyleConfig()
  private var isTransitioning = false
  private weak var attachedParentVC: UIViewController?

  private lazy var pageViewController: UIPageViewController = {
    let vc = UIPageViewController(
      transitionStyle: .pageCurl,
      navigationOrientation: .horizontal,
      options: [.spineLocation: UIPageViewController.SpineLocation.min.rawValue]
    )
    vc.isDoubleSided = false
    vc.dataSource = self
    vc.delegate = self
    return vc
  }()

  private lazy var tapRecognizer: UITapGestureRecognizer = {
    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.delegate = self
    return tap
  }()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    setupPageViewController()
  }

  private func setupPageViewController() {
    let pvcView = pageViewController.view!
    pvcView.translatesAutoresizingMaskIntoConstraints = false
    pvcView.backgroundColor = styleConfig.backgroundColor
    addSubview(pvcView)

    NSLayoutConstraint.activate([
      pvcView.topAnchor.constraint(equalTo: topAnchor),
      pvcView.leadingAnchor.constraint(equalTo: leadingAnchor),
      pvcView.trailingAnchor.constraint(equalTo: trailingAnchor),
      pvcView.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    // Disable UIPageViewController's built-in tap recognizer so our 3-zone tap
    // handles left/center/right cleanly while keeping native drag-to-curl intact.
    for gesture in pageViewController.gestureRecognizers {
      if gesture is UITapGestureRecognizer {
        gesture.isEnabled = false
      } else if gesture is UIPanGestureRecognizer {
        tapRecognizer.require(toFail: gesture)
      }
    }
    pvcView.addGestureRecognizer(tapRecognizer)
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      attachToParentViewControllerIfNeeded()
      resetCurrentPageController(force: pageViewController.viewControllers?.isEmpty ?? true)
    } else {
      detachFromParentViewController()
    }
  }

  private func findParentViewController() -> UIViewController? {
    var responder: UIResponder? = next
    while let current = responder {
      if let vc = current as? UIViewController {
        return vc
      }
      responder = current.next
    }
    return nil
  }

  private func attachToParentViewControllerIfNeeded() {
    guard attachedParentVC == nil, let parent = findParentViewController() else {
      return
    }
    parent.addChild(pageViewController)
    pageViewController.didMove(toParent: parent)
    attachedParentVC = parent
  }

  private func detachFromParentViewController() {
    guard attachedParentVC != nil else { return }
    pageViewController.willMove(toParent: nil)
    pageViewController.removeFromParent()
    attachedParentVC = nil
  }

  // MARK: - Prop Setters

  func setPageKey(_ value: String) {
    currentPageKey = value
  }

  func setBackgroundColorHex(_ hex: String) {
    if let color = UIColor(easyHex: hex) {
      styleConfig.backgroundColor = color
      backgroundColor = color
      pageViewController.view.backgroundColor = color
    }
  }

  func setTextColorHex(_ hex: String) {
    if let color = UIColor(easyHex: hex) {
      styleConfig.textColor = color
    }
  }

  func setHighlightColorHex(_ hex: String) {
    if let color = UIColor(easyHex: hex) {
      styleConfig.highlightColor = color
    }
  }

  func setFontSize(_ size: CGFloat) {
    styleConfig.fontSize = size
  }

  func setLineHeight(_ height: CGFloat) {
    styleConfig.lineHeight = height
  }

  func setHorizontalPadding(_ padding: CGFloat) {
    styleConfig.horizontalPadding = padding
  }

  func setFontFamily(_ family: String) {
    styleConfig.fontFamily = family
  }

  func commitPropsUpdate() {
    let hasVC = !(pageViewController.viewControllers?.isEmpty ?? true)
    let samePageAndLayout =
      hasVC &&
      currentPageKey == lastRenderedKey &&
      currentData.title == lastRenderedContent.title &&
      currentData.lines == lastRenderedContent.lines &&
      currentData.showTitle == lastRenderedContent.showTitle &&
      styleConfig.horizontalPadding == lastRenderedStyle.horizontalPadding

    // When only TTS highlight or colors changed on the same page, update UITextView in-place
    // so there is zero page-controller teardown flash or gesture interruption.
    if samePageAndLayout {
      if (currentData != lastRenderedContent || styleConfig != lastRenderedStyle),
         !isTransitioning,
         let visibleVC = pageViewController.viewControllers?.first as? CurlPageViewController,
         visibleVC.slot == .current
      {
        lastRenderedContent = currentData
        lastRenderedStyle = styleConfig
        visibleVC.updateInPlace(content: currentData, style: styleConfig)
      }
      return
    }

    let needsRefresh =
      currentPageKey != lastRenderedKey ||
      currentData != lastRenderedContent ||
      styleConfig != lastRenderedStyle ||
      !hasVC

    if needsRefresh {
      resetCurrentPageController(force: true)
    }
  }

  private func resetCurrentPageController(force: Bool) {
    if !force && !(pageViewController.viewControllers?.isEmpty ?? true) {
      return
    }
    isTransitioning = false
    lastRenderedKey = currentPageKey
    lastRenderedContent = currentData
    lastRenderedStyle = styleConfig

    let vc = CurlPageViewController(slot: .current, content: currentData, style: styleConfig)
    let pageKey = currentPageKey
    vc.onSpeakParagraph = { [weak self] paraIndex in
      guard let self, !self.isTransitioning, self.currentPageKey == pageKey else { return }
      self.onSpeakParagraph(["paraIndex": paraIndex, "pageKey": pageKey])
    }
    pageViewController.setViewControllers([vc], direction: .forward, animated: false, completion: nil)
  }

  // MARK: - Tap Zones (Left 26% / Center 48% / Right 26%)

  public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    var hit = touch.view
    while let view = hit, view !== self {
      if view is CurlParagraphButton { return false }
      hit = view.superview
    }
    return true
  }

  @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
    guard recognizer.state == .ended, !isTransitioning else { return }
    if let visible = pageViewController.viewControllers?.first as? CurlPageViewController,
       visible.slot == .current,
       visible.speakParagraph(at: recognizer.location(in: visible.view)) {
      return
    }

    let width = max(1, bounds.width)
    let x = recognizer.location(in: self).x
    let edgeWidth = min(width * 0.24, 150)

    if hudOpen {
      onToggleHud([:])
      return
    }

    if x >= edgeWidth && x <= width - edgeWidth {
      onToggleHud([:])
      return
    }

    if x > width - edgeWidth {
      if hasNext {
        performAnimatedTurn(forward: true)
      } else {
        onTurnNext([:])
      }
    } else {
      if hasPrev {
        performAnimatedTurn(forward: false)
      } else {
        onTurnPrev([:])
      }
    }
  }

  private func performAnimatedTurn(forward: Bool) {
    isTransitioning = true
    let targetVC = CurlPageViewController(
      slot: forward ? .next : .prev,
      content: forward ? nextData : prevData,
      style: styleConfig
    )
    pageViewController.setViewControllers(
      [targetVC],
      direction: forward ? .forward : .reverse,
      animated: true
    ) { [weak self] finished in
      guard let self else { return }
      self.isTransitioning = false
      guard finished else {
        self.commitPropsUpdate()
        return
      }
      if forward {
        self.onTurnNext([:])
      } else {
        self.onTurnPrev([:])
      }
    }
  }

  // MARK: - UIPageViewControllerDataSource

  public func pageViewController(
    _ pageViewController: UIPageViewController,
    viewControllerBefore viewController: UIViewController
  ) -> UIViewController? {
    guard let current = viewController as? CurlPageViewController,
          current.slot == .current,
          hasPrev else {
      return nil
    }
    return CurlPageViewController(slot: .prev, content: prevData, style: styleConfig)
  }

  public func pageViewController(
    _ pageViewController: UIPageViewController,
    viewControllerAfter viewController: UIViewController
  ) -> UIViewController? {
    guard let current = viewController as? CurlPageViewController,
          current.slot == .current,
          hasNext else {
      return nil
    }
    return CurlPageViewController(slot: .next, content: nextData, style: styleConfig)
  }

  // MARK: - UIPageViewControllerDelegate

  public func pageViewController(
    _ pageViewController: UIPageViewController,
    willTransitionTo pendingViewControllers: [UIViewController]
  ) {
    isTransitioning = true
  }

  public func pageViewController(
    _ pageViewController: UIPageViewController,
    didFinishAnimating finished: Bool,
    previousViewControllers: [UIViewController],
    transitionCompleted completed: Bool
  ) {
    isTransitioning = false
    guard completed else {
      commitPropsUpdate()
      return
    }
    guard let visible = pageViewController.viewControllers?.first as? CurlPageViewController else { return }
    if visible.slot == .next {
      onTurnNext([:])
    } else if visible.slot == .prev {
      onTurnPrev([:])
    }
  }
}

private extension UIColor {
  convenience init?(easyHex: String) {
    let cleaned = easyHex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else {
      return nil
    }
    let r = CGFloat((value & 0xFF0000) >> 16) / 255.0
    let g = CGFloat((value & 0x00FF00) >> 8) / 255.0
    let b = CGFloat(value & 0x0000FF) / 255.0
    self.init(red: r, green: g, blue: b, alpha: 1.0)
  }
}
