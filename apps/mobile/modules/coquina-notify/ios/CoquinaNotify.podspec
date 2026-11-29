Pod::Spec.new do |s|
  s.name           = 'CoquinaNotify'
  s.version        = '1.0.0'
  s.summary        = 'Cook timers and meal-train reminders as local notifications on the iPhone'
  s.description    = 'The iOS half of the CoquinaNotify Expo module.'
  s.author         = 'Bluegrass Digital'
  s.homepage       = 'https://bluegrass.digital'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UserNotifications', 'AudioToolbox', 'UIKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
