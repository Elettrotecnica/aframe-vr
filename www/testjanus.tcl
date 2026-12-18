set user_id [ad_conn user_id]
set package_id [ad_conn package_id]

set janus_url [parameter::get -package_id $package_id -parameter janus_url -default ""]
if {$janus_url eq ""} {
    if {[security::secure_conn_p]} {
        set janus_url https://localhost:8089/janus
    } else {
        set janus_url http://localhost:8088/janus
    }
}
