package com.arteam.node

internal object NodeIpc {
    const val START = "com.arteam.node.START"
    const val EMERGENCY_STOP = "com.arteam.node.EMERGENCY_STOP"
    const val PROJECTION = "com.arteam.node.PROJECTION"
    const val PROJECTION_DENIED = "com.arteam.node.PROJECTION_DENIED"
    const val STOP_PROJECTION = "com.arteam.node.STOP_PROJECTION"
    const val REMOTE_DECISION = "com.arteam.node.REMOTE_DECISION"
    const val LOGIN_MODE = "com.arteam.node.LOGIN_MODE"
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
    const val LIFETIME = "lifetime"
    const val PAYLOAD_LIMIT = 196_608
}
