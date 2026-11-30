Pod::Spec.new do |s|
  s.name           = 'CoquinaVoice'
  s.version        = '1.0.0'
  s.summary        = 'Hands-free Cook mode voice (speech recognition, text-to-speech, natural voice playback)'
  s.description    = 'The Flutter app CoquinaVoice as an Expo module.'
  s.author         = 'Bluegrass Digital'
  s.homepage       = 'https://bluegrass.digital'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Speech', 'AVFoundation'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
