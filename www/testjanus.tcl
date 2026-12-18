set user_id [ad_conn user_id]
set package_id [ad_conn package_id]

set janus_url [parameter::get -package_id $package_id -parameter janus_url -default ""]
if {$janus_url eq ""} {
    if {[security::secure_conn_p]} {
        set janus_url ws://localhost:8089/janus
    } else {
        set janus_url wss://localhost:8088/janus
    }
}

set janus_room [parameter::get -package_id $package_id -parameter janus_room]
set janus_room_pin [parameter::get -package_id $package_id -parameter janus_room_pin]
