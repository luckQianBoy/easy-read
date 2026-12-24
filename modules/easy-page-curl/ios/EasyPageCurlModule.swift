import ExpoModulesCore

public final class EasyPageCurlModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EasyPageCurl")

    View(EasyPageCurlView.self) {
      Events("onTurnNext", "onTurnPrev", "onToggleHud", "onSpeakParagraph")

      Prop("pageKey") { (view: EasyPageCurlView, value: String) in
        view.setPageKey(value)
      }

      Prop("currentTitle") { (view: EasyPageCurlView, value: String) in
        view.currentData.title = value
      }
      Prop("currentLines") { (view: EasyPageCurlView, value: [String]) in
        view.currentData.lines = value
      }
      Prop("currentShowTitle") { (view: EasyPageCurlView, value: Bool) in
        view.currentData.showTitle = value
      }

      Prop("prevTitle") { (view: EasyPageCurlView, value: String) in
        view.prevData.title = value
      }
      Prop("prevLines") { (view: EasyPageCurlView, value: [String]) in
        view.prevData.lines = value
      }
      Prop("prevShowTitle") { (view: EasyPageCurlView, value: Bool) in
        view.prevData.showTitle = value
      }
      Prop("hasPrev") { (view: EasyPageCurlView, value: Bool) in
        view.hasPrev = value
      }

      Prop("nextTitle") { (view: EasyPageCurlView, value: String) in
        view.nextData.title = value
      }
      Prop("nextLines") { (view: EasyPageCurlView, value: [String]) in
        view.nextData.lines = value
      }
      Prop("nextShowTitle") { (view: EasyPageCurlView, value: Bool) in
        view.nextData.showTitle = value
      }
      Prop("hasNext") { (view: EasyPageCurlView, value: Bool) in
        view.hasNext = value
      }

      Prop("backgroundColorHex") { (view: EasyPageCurlView, value: String) in
        view.setBackgroundColorHex(value)
      }
      Prop("textColorHex") { (view: EasyPageCurlView, value: String) in
        view.setTextColorHex(value)
      }
      Prop("highlightColorHex") { (view: EasyPageCurlView, value: String) in
        view.setHighlightColorHex(value)
      }
      Prop("highlightIsTitle") { (view: EasyPageCurlView, value: Bool) in
        view.currentData.highlightIsTitle = value
      }
      Prop("highlightBlockIndex") { (view: EasyPageCurlView, value: Int) in
        view.currentData.highlightBlockIndex = value
      }
      Prop("highlightStart") { (view: EasyPageCurlView, value: Int) in
        view.currentData.highlightStart = value
      }
      Prop("highlightEnd") { (view: EasyPageCurlView, value: Int) in
        view.currentData.highlightEnd = value
      }
      Prop("paragraphPlayIndexes") { (view: EasyPageCurlView, value: [Int]) in
        view.currentData.paragraphPlayIndexes = value
      }
      Prop("fontSize") { (view: EasyPageCurlView, value: Double) in
        view.setFontSize(CGFloat(value))
      }
      Prop("lineHeight") { (view: EasyPageCurlView, value: Double) in
        view.setLineHeight(CGFloat(value))
      }
      Prop("horizontalPadding") { (view: EasyPageCurlView, value: Double) in
        view.setHorizontalPadding(CGFloat(value))
      }
      Prop("fontFamily") { (view: EasyPageCurlView, value: String) in
        view.setFontFamily(value)
      }
      Prop("hudOpen") { (view: EasyPageCurlView, value: Bool) in
        view.hudOpen = value
      }

      OnViewDidUpdateProps { (view: EasyPageCurlView) in
        view.commitPropsUpdate()
      }
    }
  }
}
