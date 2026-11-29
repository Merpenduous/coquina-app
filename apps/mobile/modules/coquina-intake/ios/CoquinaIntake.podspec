Pod::Spec.new do |s|
  s.name           = 'CoquinaIntake'
  s.version        = '1.0.0'
  s.summary        = 'Share inbox, file copies and Snap on the iPhone'
  s.description    = 'The iOS half of the CoquinaIntake Expo module.'
  s.author         = 'Bluegrass Digital'
  s.homepage       = 'https://bluegrass.digital'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Vision', 'UIKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
