require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'EasyNowPlaying'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = 'MIT'
  s.author         = 'EasyRead'
  s.homepage       = 'https://github.com/easy-read'
  s.platforms      = {
    :ios => '16.0'
  }
  s.source         = { :git => '' }
  s.static_framework = true
  s.frameworks     = 'AVFoundation', 'MediaPlayer', 'UIKit'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
end
