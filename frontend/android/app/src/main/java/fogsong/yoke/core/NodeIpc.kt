package fogsong.yoke.core

import fogsong.yoke.BuildConfig

internal object NodeIpc {
    const val START = BuildConfig.APPLICATION_ID + ".START"
    const val EMERGENCY_STOP = BuildConfig.APPLICATION_ID + ".EMERGENCY_STOP"
    const val PROJECTION = BuildConfig.APPLICATION_ID + ".PROJECTION"
    const val PROJECTION_DENIED = BuildConfig.APPLICATION_ID + ".PROJECTION_DENIED"
    const val STOP_PROJECTION = BuildConfig.APPLICATION_ID + ".STOP_PROJECTION"
    const val REMOTE_DECISION = BuildConfig.APPLICATION_ID + ".REMOTE_DECISION"
    const val AI_CONTROL_DECISION = BuildConfig.APPLICATION_ID + ".AI_CONTROL_DECISION"
    const val LOGIN_MODE = BuildConfig.APPLICATION_ID + ".LOGIN_MODE"
    const val DESCRIBE = 1
    const val READY = 2
    const val CONNECT = 3
    const val DISCONNECT = 4
    const val PACKET = 5
    const val ASK_CONSENT = 6
    const val CONFIRM = 7
    const val LOGIN = 9
    const val NATIVE_STATUS = 10
    const val FRAME_ACK = 11
    const val VISIBILITY = 12
    const val SETTINGS_SUBSCRIBE = 13
    const val SETTINGS_UNSUBSCRIBE = 14
    const val SETTINGS_STATE = 15
    const val SETTINGS_SAVE_CENTER = 16
    const val SETTINGS_SAVE_MODEL = 17
    const val SETTINGS_REFRESH = 18
    const val SETTINGS_CANCEL_LOGIN = 19
    const val BRIDGE_STATUS = 20
    const val REQUEST_PROJECTION = 21
    const val CANCEL_CONSENT = 22
    const val SETTINGS_SET_TRUST_CONTROL = 23
    const val SETTINGS_SET_SHARE_AUDIO = 24
    const val SETTINGS_SET_AI_CONTROL_SCOPE = 25
    const val AI_CONTROL_REVIEW = 26
    const val REMOTE_CONTROL_REVIEW = 27
    const val SETTINGS_SET_ALLOW_SELF_CONTROL = 28
    const val SETTINGS_SET_SHIZUKU_KEEP_ALIVE = 29
    const val SETTINGS_SHIZUKU_RESTORE = 30
    const val LIFETIME = "lifetime"
    const val PAYLOAD_LIMIT = 196_608
}
