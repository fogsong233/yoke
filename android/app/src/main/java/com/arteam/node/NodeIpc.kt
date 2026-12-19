package com.arteam.node

internal object NodeIpc {
    const val START = "com.arteam.node.START"
    const val EMERGENCY_STOP = "com.arteam.node.EMERGENCY_STOP"
    const val PROJECTION = "com.arteam.node.PROJECTION"
    const val STOP_PROJECTION = "com.arteam.node.STOP_PROJECTION"
    const val OPEN_SETTINGS = "com.arteam.node.OPEN_SETTINGS"
    const val DESCRIBE = 1
    const val READY = 2
    const val CONNECT = 3
    const val DISCONNECT = 4
    const val PACKET = 5
    const val ASK_CONSENT = 6
    const val CONFIRM = 7
    const val TREE = 8
    const val LOGIN = 9
    const val NATIVE_STATUS = 10
    const val FRAME_ACK = 11
    const val VISIBILITY = 12
    const val LIFETIME = "lifetime"
    const val PAYLOAD_LIMIT = 196_608
}
