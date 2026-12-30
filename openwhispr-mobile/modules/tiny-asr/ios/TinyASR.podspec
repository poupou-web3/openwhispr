Pod::Spec.new do |s|
  s.name = 'TinyASR'
  s.version = '0.1.0'
  s.summary = 'Local TinyASR keyboard model management'
  s.homepage = 'https://github.com/poupou-web3/openwhispr'
  s.author = 'OpenWhispr'
  s.license = 'MIT'
  s.platform = :ios, '17.0'
  s.swift_version = '5.9'
  s.source = { git: s.homepage + '.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.libraries = 'z'
  s.source_files = '*.swift'
  if File.directory?(File.join(__dir__, 'CTinyASR.xcframework'))
    s.vendored_frameworks = 'CTinyASR.xcframework'
  end
end
