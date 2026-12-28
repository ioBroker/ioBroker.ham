# Older changes
## 5.2.4 (2022-09-15)
* (Apollon77) Prevent crash when accessing a state which is not controllable anymore

## 5.2.3 (2022-09-14)
* (Apollon77) Optimize Accessory processing

## 5.2.2 (2022-09-14)
* (Apollon77) make compatible to more plugins

## 5.2.1 (2022-09-12)
* (Apollon77) make compatible to more plugins

## 5.1.0 (2022-08-17)
* IMPORTANT update Homebridge and wrapper to 1.5.0 (latest as of today). IMPORTANT: Requires also Homebridge 1.5.x installed when using global mode and local mode will update to 1.5.x too! Check your plugins for updates!

## 5.0.2 (2022-07-20)
* (bluefox) Update tab GUI

## 5.0.1 (2022-06-28)
* (Apollon77) Make sure values are set after objects were created

## 5.0.0 (2022-06-27)
* IMPORTANT update Homebridge and wrapper to 1.4.1 (latest as of today). IMPORTANT: Requires also Homebridge 1.4.x installed when using global mode and local mode will update to 1.4.x too! Check your plugins for updates!
* (Apollon77) Sync forbidden characters with ioBroker standard - Object IDs might change with this version!
* (Apollon77) Basically allow to specify http URLS as plugins in the main configuration list (not the tab!)
* (Apollon77) Also try to register on external accessories like cameras (experimental)
* (Apollon77) Fix loading issues with the tab

## 4.0.4 (2022-06-07)
* (bluefox) Corrected configuration in dark theme

## 4.0.3 (2022-03-20)
* (bluefox) Update packages

## 4.0.2 (2021-05-08)
* (Apollon77) prevent warnings in js-controller 3.3

## 4.0.1 (2021-03-24)
* (Apollon77) update Homebridge and wrapper to 1.3.4 (latest as of today). IMPORTANT: Requires also Homebridge 1.3.x installed when using global mode and local mode will update to 1.3.x too! Check your plugins for updates!
* (UncleSamSwiss) Add an experimental version of new plugin selection and configuration tab - TRY IT OUT!
* (Apollon77) IMPORTANT: Configurations in local/global mode with child bridges will NOT work because ioBroker can not access the data on the child bridge processes!

## 3.0.2 (2020-11-29)
* (Apollon77) update Homebridge in wrapper to 1.1.6 (latest as of today)

## 3.0.1 (2020-08-08)
* (Apollon77) set a very high limit (again) on allowed accessories and services because irrelevant

## 3.0.0 (2020-08-04)
* (Apollon77) BREAKING: ONLY WORKS WITH HOMEBRIDGE 1.1.x+ AND Node.js >=10.17.0!! Make sure plugins support it AND Homebridge is updated to 1.1.x when you use the Global Mode!

## 1.1.2 (2019-07-08)
* (Apollon77) Allow more than 149 accessories in wrapper mode

## 1.1.1 (2019-07-05)
* (Apollon77) Add option to update NPM modules in Admin. Reinstall will happen after saving settings
* (Apollon77) Enhance NPM installation handling
* (Apollon77) Allow to specify special version of Homebridge NPM packages using name@version
* (Apollon77) Allow to specify Homebridge command line options. They will be added to the command line arguments (Some plugins need that or special features are only available with it)
* (Apollon77) Add "Local" mode that installs an own Homebridge and run it as bridge

## 1.0.1 (2019-01-16)
* (SchumyHao) Add Chinese support

## 1.0.0 (WIP)
* (Apollon77) add polling interval to global mode
* (Apollon77) add option to use insecure flag in wrapper mode

## 0.4.5 (2018.08.21)
* (Apollon77) issues fixed

## 0.4.4 (2018.08.07)
* (Apollon77) corrected automatic role determination and bugs fixed

## 0.4.2 (2018.06.25)
* (Apollon77) Fix for global mode

## 0.4.1 (2018.06.21)
* (Apollon77) option to poll values from the plugins added and other optimizations

## 0.3.1 (2018.06.20)
* (kirovilya) Fixed a bug in global mode that values were not reported back to iOS devices

## 0.3.0 (2018.06.20)
* (bluefox) Support of ham plugins was added

## 0.2.6 (2018.06.19)
* (Apollon77) Updates for Homebridge-Wrapper

## 0.2.5 (2018.06.18)
* (Apollon77) Catch all console logs from Homebridge and make available as debug log

## 0.2.4 (2018.06.18)
* (Apollon77) Updates for Homebridge-Wrapper

## 0.2.3 (2018.06.17)
* (Apollon77) Updates for Homebridge-Wrapper

## 0.2.2 (2018.06.17)
* (Bluefox) Fixes for JSON editor in Firefox and Chrome

## 0.2.0/0.2.1 (2018.06.17)
* (Apollon77) Public test version with both modes
* (Bluefox) Admin3

## 0.1.0 (2018.06.09)
* (Apollon77) Update for working mode 1

## 0.0.1 (2018.03.24)
* (kirovilya) initial commit
